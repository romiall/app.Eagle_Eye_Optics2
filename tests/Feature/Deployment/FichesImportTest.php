<?php

namespace Tests\Feature\Deployment;

use App\Domain\Access\StaffRoles;
use App\Domain\Shared\Ulid;
use Illuminate\Support\Facades\DB;
use Tests\Support\AccessFixtures;
use Tests\Support\MigratedDatabase;
use Tests\TestCase;

/**
 * Reprise des fiches du cabinet (`eeo:fiches:import`) sur des données FICTIVES : simulation sans écriture, catalogue réel
 * posé et articles absents désactivés (sauf celui des frais d'examen), stock d'ouverture, patients repris (dossier
 * historique), catégories de dépenses, relance sans doublon.
 */
final class FichesImportTest extends TestCase
{
    use AccessFixtures;
    use MigratedDatabase;

    private string $clinicId = '';

    private string $file = '';

    protected function setUp(): void
    {
        parent::setUp();
        $this->clinicId = $this->makeClinic();
        $this->makeStaff($this->clinicId, StaffRoles::MANAGER, 'gerante.fictive');
        $this->artisan('eeo:sales:bootstrap')->assertSuccessful();
        $this->file = (string) tempnam(sys_get_temp_dir(), 'eeo-fiches-');
    }

    protected function tearDown(): void
    {
        @unlink($this->file);
        parent::tearDown();
    }

    public function test_la_simulation_n_ecrit_rien(): void
    {
        $this->legacyItem();
        $this->writeFile();

        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'gerante.fictive'])
            ->expectsOutputToContain('Simulation')
            ->expectsOutputToContain('ANCIEN')
            ->assertSuccessful();

        $this->assertSame(1, DB::table('catalog_items')->count());
        $this->assertSame(1, (int) DB::table('catalog_items')->where('reference', 'ANCIEN')->value('active'));
        $this->assertSame(0, DB::table('patient_records')->count());
        $this->assertSame(0, DB::table('stock_movements')->count());
        $this->assertSame(0, DB::table('expense_categories')->count());
    }

    public function test_la_reprise_pose_le_catalogue_le_stock_et_les_patients(): void
    {
        $this->legacyItem();
        $this->writeFile();

        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true])
            ->expectsOutputToContain('aucune règle fiscale exonérée validée')
            ->assertSuccessful();

        $this->assertSame(['ART-A', 'ART-B'], DB::table('catalog_items')->where('active', 1)->orderBy('reference')->pluck('reference')->all());
        $this->assertSame(0, DB::table('catalog_items')->where('active', 1)->whereNotNull('tax_rule_id')->count(), 'Sans règle validée, aucune taxe n\'est inventée.');
        $this->assertSame(0, (int) DB::table('catalog_items')->where('reference', 'ANCIEN')->value('active'), 'Un article absent des fiches est désactivé, jamais supprimé.');
        $this->assertSame(1000, (int) DB::table('catalog_items')->where('reference', 'ART-A')->value('sale_price'));
        $this->assertSame('NONE', DB::table('catalog_items')->where('reference', 'ART-B')->value('stock_mode'));

        $position = DB::table('stock_positions')->where('item_id', DB::table('catalog_items')->where('reference', 'ART-A')->value('id'))->first();
        $this->assertNotNull($position);
        $this->assertSame('5.000', $position->on_hand);
        $this->assertSame(1, DB::table('stock_movements')->where('kind', 'OPENING')->count());

        $this->assertSame(3, DB::table('patient_records')->count());
        $alice = DB::table('patient_records')->where('last_name', 'FICTIF')->where('first_names', 'Alice')->first();
        $this->assertNotNull($alice);
        $this->assertSame([1, '2023-01-10', 'F'], [(int) $alice->legacy_record, $alice->first_known_visit_on, $alice->sex]);
        $this->assertNotNull($alice->birth_date_missing_reason, 'Aucune date de naissance n\'est inventée.');
        $this->assertNull($alice->birth_date);

        $bob = DB::table('patient_records')->where('first_names', 'Bob')->first();
        $this->assertNotNull($bob);
        $this->assertNull($bob->phone_primary);
        $this->assertNotNull($bob->phone_missing_reason);

        $unreadable = DB::table('patient_records')->where('last_name', 'EXEMPLE')->first();
        $this->assertNotNull($unreadable);
        $this->assertNull($unreadable->phone_primary);
        $this->assertStringContainsString('illisible', (string) $unreadable->phone_missing_reason);
    }

    public function test_la_reprise_est_relancable_sans_doublon(): void
    {
        $this->writeFile();
        $options = ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true];
        $this->artisan('eeo:fiches:import', $options)->assertSuccessful();
        $counts = $this->counts();

        $this->artisan('eeo:fiches:import', $options)->assertSuccessful();

        $this->assertSame($counts, $this->counts());
        $this->assertSame(2, DB::table('expense_categories')->count());
    }

    public function test_un_patient_deja_saisi_a_l_ecran_n_est_pas_recree(): void
    {
        $this->writeFile();
        $options = ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true, '--etapes' => 'patients'];
        $this->artisan('eeo:fiches:import', $options)->assertSuccessful();
        // Fiche saisie à l'écran depuis la mise en service (pas un dossier historique) : même nom, même téléphone.
        DB::table('patient_records')->where('first_names', 'Alice')->update(['legacy_record' => 0, 'first_known_visit_on' => null, 'first_visit_certified' => 0]);

        $this->artisan('eeo:fiches:import', $options)->assertSuccessful();

        $this->assertSame(1, DB::table('patient_records')->where('last_name', 'FICTIF')->where('first_names', 'Alice')->count(), 'Aucun doublon d\'une fiche saisie à l\'écran.');
        $this->assertSame(0, (int) DB::table('patient_records')->where('first_names', 'Alice')->value('legacy_record'), 'La fiche existante est gardée telle quelle.');
        $this->assertSame(3, DB::table('patient_records')->count());
    }

    public function test_un_prix_corrige_dans_les_fiches_met_l_article_a_jour(): void
    {
        $exempt = $this->exemptRule();
        $this->writeFile();
        $options = ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true, '--etapes' => 'catalogue'];
        $this->artisan('eeo:fiches:import', $options)->expectsOutputToContain('règle fiscale EXO')->assertSuccessful();
        $this->assertSame([$exempt, $exempt], DB::table('catalog_items')->orderBy('reference')->pluck('tax_rule_id')->all(), 'Un article créé reçoit la règle exonérée validée par la gérante (facturable en production).');

        // Réglage fait ensuite par la gérante à l'écran : une mise à jour venue des fiches ne l'efface pas.
        DB::table('catalog_items')->where('reference', 'ART-A')->update(['purchase_cost' => 600]);
        $this->writeFile(['catalogue' => [$this->article('ART-A', 'Article fictif A', 1500, 'STOCKED', 5), $this->article('ART-B', 'Article fictif B', 2000, 'NONE')]]);
        $this->artisan('eeo:fiches:import', $options)->assertSuccessful();

        $item = DB::table('catalog_items')->where('reference', 'ART-A')->first();
        $this->assertNotNull($item);
        $this->assertSame([1500, 2, 600, $exempt], [(int) $item->sale_price, (int) $item->version, (int) $item->purchase_cost, $item->tax_rule_id]);
    }

    public function test_les_categories_de_depenses_sont_creees_une_fois_et_jamais_ecrasees(): void
    {
        $this->writeFile();
        $options = ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true, '--etapes' => 'categories'];

        $this->artisan('eeo:fiches:import', $options)->expectsOutputToContain('Catégorie de dépenses à créer : MONTAGE')->assertSuccessful();

        $this->assertSame(['DEPOT', 'MONTAGE'], DB::table('expense_categories')->orderBy('code')->pluck('code')->all());
        $this->assertSame('Dépôt', DB::table('expense_categories')->where('code', 'DEPOT')->value('name'));
        $this->assertSame(1, (int) DB::table('expense_categories')->where('code', 'DEPOT')->value('active'));

        DB::table('expense_categories')->where('code', 'MONTAGE')->update(['name' => 'Montage (atelier)']);
        $this->artisan('eeo:fiches:import', $options)->assertSuccessful();

        $this->assertSame(2, DB::table('expense_categories')->count());
        $this->assertSame('Montage (atelier)', DB::table('expense_categories')->where('code', 'MONTAGE')->value('name'), 'Une catégorie renommée par la gérante n\'est pas écrasée.');
    }

    public function test_l_article_des_frais_d_examen_n_est_jamais_desactive(): void
    {
        $this->legacyItem();
        $this->writeFile();
        config(['eeo.billing.exam_fee_item_reference' => 'ANCIEN']);

        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true, '--etapes' => 'catalogue'])
            ->expectsOutputToContain('frais d\'examen')
            ->assertSuccessful();

        $this->assertSame(1, (int) DB::table('catalog_items')->where('reference', 'ANCIEN')->value('active'), 'Désactiver l\'article des frais d\'examen bloquerait les examens.');
    }

    public function test_un_fichier_sans_catalogue_ne_retire_rien(): void
    {
        $this->legacyItem();
        $this->writeFile(['catalogue' => []]);

        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'gerante.fictive', '--appliquer' => true])->assertFailed();

        $this->assertSame(1, (int) DB::table('catalog_items')->where('reference', 'ANCIEN')->value('active'));
    }

    public function test_les_arguments_invalides_sont_refuses(): void
    {
        $this->writeFile();

        $this->artisan('eeo:fiches:import', ['fichier' => $this->file])->expectsOutputToContain('--login')->assertFailed();
        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'inconnu'])->expectsOutputToContain('introuvable')->assertFailed();
        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'gerante.fictive', '--etapes' => 'ventes'])->expectsOutputToContain('Étapes admises')->assertFailed();
        $this->artisan('eeo:fiches:import', ['fichier' => $this->file.'.absent', '--login' => 'gerante.fictive'])->expectsOutputToContain('introuvable')->assertFailed();

        file_put_contents($this->file, '{"version": 2}');
        $this->artisan('eeo:fiches:import', ['fichier' => $this->file, '--login' => 'gerante.fictive'])->expectsOutputToContain('version 1')->assertFailed();
        $this->assertSame(0, DB::table('patient_records')->count());
    }

    /**
     * @return list<int>
     */
    private function counts(): array
    {
        return [
            DB::table('catalog_items')->count(), DB::table('patient_records')->count(), DB::table('stock_movements')->count(),
            DB::table('expense_categories')->count(), DB::table('audit_events')->count(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function article(string $reference, string $name, int $price, string $mode, ?int $quantity = null): array
    {
        return ['reference' => $reference, 'category_code' => 'OTHER', 'name' => $name, 'unit_code' => 'UNIT', 'sale_price' => $price, 'stock_mode' => $mode, 'opening_quantity' => $quantity];
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function writeFile(array $overrides = []): void
    {
        $data = array_merge([
            'version' => 1,
            'catalogue' => [$this->article('ART-A', 'Article fictif A', 1000, 'STOCKED', 5), $this->article('ART-B', 'Article fictif B', 2000, 'NONE')],
            'patients' => [
                ['cle' => 'p1', 'nom' => 'FICTIF', 'prenoms' => 'Alice', 'sexe' => 'F', 'tel' => '+237600000001', 'tel2' => null, 'premiere_visite' => '2023-01-10'],
                ['cle' => 'p2', 'nom' => 'FICTIF', 'prenoms' => 'Bob', 'sexe' => 'M', 'tel' => null, 'tel2' => null, 'premiere_visite' => '2023-02-11'],
                ['cle' => 'p3', 'nom' => 'EXEMPLE', 'prenoms' => null, 'sexe' => 'UNKNOWN', 'tel' => '12', 'tel2' => null, 'premiere_visite' => '2024-03-12'],
            ],
            'categories_depenses' => [
                ['code' => 'MONTAGE', 'name' => 'Montage', 'lignes' => 40, 'total' => 100000],
                ['code' => 'DEPOT', 'name' => 'Dépôt', 'lignes' => 35, 'total' => 900000],
            ],
        ], $overrides);
        file_put_contents($this->file, json_encode($data, JSON_THROW_ON_ERROR));
    }

    /**
     * Règle exonérée FICTIVE (0 %), active et validée par la gérante, comme celle que le cabinet a choisie.
     */
    private function exemptRule(): string
    {
        $id = Ulid::generate();
        DB::table('tax_rules')->insert([
            'id' => $id, 'clinic_id' => $this->clinicId, 'code' => 'EXO', 'label' => 'Exonération fictive', 'rate_percent' => '0.0000', 'active' => 1,
            'validated_by' => DB::table('users')->where('login', 'gerante.fictive')->value('id'), 'validated_at' => '2026-10-20 08:00:00.000000',
            'legal_note' => 'Fictive', 'version' => 1,
        ]);

        return $id;
    }

    private function legacyItem(): void
    {
        DB::table('catalog_items')->insert([
            'id' => Ulid::generate(), 'clinic_id' => $this->clinicId, 'reference' => 'ANCIEN', 'category_code' => 'OTHER', 'name' => 'Article fictif ancien',
            'unit_code' => 'UNIT', 'quantity_integer_only' => 1, 'sale_price' => 100, 'stock_mode' => 'NONE', 'requires_expiry' => 0, 'active' => 1,
        ]);
    }
}
