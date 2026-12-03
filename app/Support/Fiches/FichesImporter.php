<?php

namespace App\Support\Fiches;

use App\Application\Command;
use App\Application\CommandBus;
use App\Domain\Billing\Catalog\TaxRegime;
use App\Domain\Billing\Setup\SalesBootstrap;
use App\Domain\Patients\Rules\PatientIdentity;
use App\Domain\Shared\BusinessError;
use App\Domain\Shared\CommandContext;
use App\Domain\Shared\RuleViolation;
use App\Domain\Shared\Ulid;
use App\Domain\Shared\ValueObjects\CivilDate;
use App\Domain\Shared\ValueObjects\Text;
use App\Models\User;
use Carbon\CarbonImmutable;
use DomainException;
use Illuminate\Support\Facades\DB;
use stdClass;

/**
 * Reprise des fiches papier du cabinet (catalogue réel, stock d'ouverture, patients) par le chemin central de commandes :
 * mêmes règles, même audit, mêmes numéros que par l'API, au nom du compte de la gérante. Rien n'est écrit sans `$apply` ;
 * la simulation passe par les mêmes validations. Relançable : un article, un stock d'ouverture ou un patient déjà connu
 * (repris auparavant ou saisi à l'écran : même nom et même téléphone) est reconnu et laissé intact (un article dont le
 * prix ou le nom a changé est mis à jour, seuls les champs des fiches changent).
 *
 * Règle fiscale d'un article créé : la règle exonérée (0 %) active et validée par la gérante (`TaxRegime::defaultExempt`,
 * celle qu'une ligne hors catalogue reçoit déjà), car une facture de production refuse une ligne sans règle validée.
 * Aucune taxe n'est inventée : sans règle exonérée validée, l'article est créé sans règle et la sortie le signale.
 *
 * Les données réelles ne sont jamais dans le dépôt : elles viennent d'un fichier JSON produit hors dépôt par
 * `tools/import/normaliser-fiches.py`.
 */
final class FichesImporter
{
    public const STEPS = ['catalogue', 'stock', 'patients', 'categories'];

    private const BIRTH_REASON = 'Date de naissance non notée sur les fiches papier du cabinet (reprise).';

    private const PHONE_REASON = 'Téléphone non noté sur la fiche papier du cabinet (reprise).';

    private const PHONE_UNREADABLE = 'Numéro illisible sur la fiche papier du cabinet (reprise).';

    /** @var list<string> */
    private array $failures = [];

    public function __construct(private readonly CommandBus $bus) {}

    /**
     * @param  array<string, mixed>  $data  contenu du fichier normalisé
     * @param  list<string>  $steps  parmi STEPS
     * @param  callable(string): void  $say  journal de progression
     * @return array<string, int|list<string>> compteurs et échecs
     */
    public function run(array $data, User $manager, bool $apply, array $steps, callable $say): array
    {
        $this->failures = [];
        $report = [];
        $clinicId = (string) $manager->clinic_id;

        if (in_array('catalogue', $steps, true)) {
            $report += $this->catalogue($data, $manager, $clinicId, $apply, $say);
        }
        if (in_array('stock', $steps, true)) {
            $report += $this->stock($data, $manager, $clinicId, $apply, $say);
        }
        if (in_array('patients', $steps, true)) {
            $report += $this->patients($data, $manager, $clinicId, $apply, $say);
        }
        if (in_array('categories', $steps, true)) {
            $report += $this->categories($data, $manager, $clinicId, $apply, $say);
        }
        $report['echecs'] = $this->failures;

        return $report;
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  callable(string): void  $say
     * @return array<string, int>
     */
    private function catalogue(array $data, User $manager, string $clinicId, bool $apply, callable $say): array
    {
        $wanted = $this->items($data);
        if ($wanted === []) {
            throw new DomainException('Le fichier ne contient aucun article de catalogue : rien n\'est retiré du catalogue existant.');
        }

        $created = $updated = $kept = $retired = $protected = 0;
        $examReference = trim((string) config('eeo.billing.exam_fee_item_reference', ''));
        $exempt = TaxRegime::defaultExempt($clinicId);
        $taxLabel = $exempt === null ? 'sans règle fiscale' : 'règle fiscale '.(string) $exempt->code;
        foreach ($wanted as $item) {
            $fields = $this->itemFields($item);
            $current = DB::table('catalog_items')->where('clinic_id', $clinicId)->where('reference', $fields['reference'])->first();
            if ($current === null) {
                $fields['tax_rule_id'] = $exempt === null ? null : (string) $exempt->id;
                $say("Article à créer : {$fields['reference']} — {$fields['name']} ({$fields['sale_price']} FCFA, {$fields['stock_mode']}, {$taxLabel})");
                if ($apply) {
                    $this->dispatch($manager, 'CreateCatalogItem', $fields, null, null, 'fiches-article-'.$fields['reference']);
                }
                $created++;

                continue;
            }
            if ($this->sameItem($current, $fields)) {
                $kept++;

                continue;
            }
            $say("Article à mettre à jour : {$fields['reference']} — {$fields['name']} ({$fields['sale_price']} FCFA)");
            if ($apply) {
                // Seuls les champs des fiches changent : règle fiscale, coût d'achat, seuils et marque restent ceux du cabinet.
                $changes = array_intersect_key($fields, array_flip(['name', 'category_code', 'unit_code', 'sale_price', 'stock_mode', 'active']));
                if ($fields['unit_code'] !== (string) $current->unit_code) {
                    $changes['quantity_integer_only'] = $fields['quantity_integer_only'];
                }
                $this->dispatch($manager, 'UpdateCatalogItem', array_merge($this->currentFields($current), $changes), (string) $current->id, (int) $current->version, 'fiches-article-'.$fields['reference']);
            }
            $updated++;
        }
        if ($created > 0 && $exempt === null) {
            $say('Attention : aucune règle fiscale exonérée validée par la gérante ; les articles créés n\'auront pas de règle fiscale et une facture de production les refusera tant qu\'elle n\'en aura pas choisi une.');
        }

        $references = array_map(static fn (array $item): string => (string) $item['reference'], $wanted);
        $others = DB::table('catalog_items')->where('clinic_id', $clinicId)->where('active', 1)->whereNotIn('reference', $references)->orderBy('reference')->get();
        foreach ($others as $other) {
            if ($examReference !== '' && (string) $other->reference === $examReference) {
                // L'article des frais d'examen est désigné par sa référence : le désactiver bloquerait les examens.
                $say("Article conservé : {$other->reference} — {$other->name} est l'article des frais d'examen (EEO_EXAM_FEE_ITEM_REFERENCE) ; changez la variable avant de le retirer.");
                $protected++;

                continue;
            }
            $say("Article absent des fiches, à désactiver : {$other->reference} — {$other->name}");
            if ($apply) {
                $fields = array_merge($this->currentFields($other), ['active' => false, 'public_visibility' => false]);
                $this->dispatch($manager, 'UpdateCatalogItem', $fields, (string) $other->id, (int) $other->version, 'fiches-retrait-'.$other->reference);
            }
            $retired++;
        }

        return ['articles_crees' => $created, 'articles_mis_a_jour' => $updated, 'articles_deja_conformes' => $kept, 'articles_desactives' => $retired, 'articles_conserves' => $protected];
    }

    /**
     * Catégories de dépenses : les mots que le cabinet emploie le plus sur sa fiche de dépenses (aucune catégorie n'est
     * préconfigurée, la liste vient du cabinet). Une catégorie déjà présente (même code) est laissée telle quelle : la
     * gérante a pu la renommer.
     *
     * @param  array<string, mixed>  $data
     * @param  callable(string): void  $say
     * @return array<string, int>
     */
    private function categories(array $data, User $manager, string $clinicId, bool $apply, callable $say): array
    {
        $wanted = is_array($data['categories_depenses'] ?? null) ? $data['categories_depenses'] : [];
        $created = $kept = 0;
        foreach ($wanted as $category) {
            if (! is_array($category) || ! is_string($category['code'] ?? null) || ! is_string($category['name'] ?? null)) {
                continue;
            }
            $code = $category['code'];
            $name = $category['name'];
            if (DB::table('expense_categories')->where('clinic_id', $clinicId)->where('code', $code)->exists()) {
                $kept++;

                continue;
            }
            $say("Catégorie de dépenses à créer : {$code} — {$name}");
            if ($apply) {
                $categoryId = Ulid::generate();
                try {
                    $this->dispatch($manager, 'SaveExpenseCategory', ['category_id' => $categoryId, 'code' => $code, 'name' => $name, 'active' => true], $categoryId, null, 'fiches-categorie-'.$code);
                } catch (BusinessError|DomainException $refused) {
                    $this->failures[] = 'Catégorie '.$code.' : '.$refused->getMessage();

                    continue;
                }
            }
            $created++;
        }

        return ['categories_creees' => $created, 'categories_deja_presentes' => $kept];
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  callable(string): void  $say
     * @return array<string, int>
     */
    private function stock(array $data, User $manager, string $clinicId, bool $apply, callable $say): array
    {
        $locationId = DB::table('stock_locations')->where('clinic_id', $clinicId)->where('code', SalesBootstrap::LOCATION_CODE)->where('active', 1)->value('id');
        if (! is_string($locationId)) {
            throw new DomainException('L\'emplacement de stock principal est introuvable : lancez d\'abord php artisan eeo:sales:bootstrap.');
        }

        $lines = [];
        $already = 0;
        foreach ($this->items($data) as $item) {
            $quantity = (int) ($item['opening_quantity'] ?? 0);
            if ($quantity <= 0 || ($item['stock_mode'] ?? '') !== 'STOCKED') {
                continue;
            }
            $itemId = DB::table('catalog_items')->where('clinic_id', $clinicId)->where('reference', $item['reference'])->value('id');
            if (! is_string($itemId)) {
                if ($apply) {
                    $this->failures[] = "Stock : l'article {$item['reference']} est introuvable (jouez d'abord l'étape catalogue).";
                } else {
                    // Simulation : l'article n'existe pas encore, son stock serait enregistré à sa suite.
                    $say("Stock d'ouverture prévu : {$item['reference']} × {$quantity}");
                    $lines[] = null;
                }

                continue;
            }
            $moved = DB::table('stock_movements')
                ->join('stock_positions', static function ($join): void {
                    $join->on('stock_positions.clinic_id', '=', 'stock_movements.clinic_id')->on('stock_positions.id', '=', 'stock_movements.position_id');
                })
                ->where('stock_positions.clinic_id', $clinicId)
                ->where('stock_positions.item_id', $itemId)
                ->where('stock_positions.location_id', $locationId)
                ->exists();
            if ($moved) {
                $already++;

                continue;
            }
            $say("Stock d'ouverture : {$item['reference']} × {$quantity}");
            $lines[] = ['movement_id' => Ulid::generate(), 'item_id' => $itemId, 'location_id' => $locationId, 'lot' => null, 'quantity' => (string) $quantity, 'unit_cost' => null];
        }

        $real = array_values(array_filter($lines));
        if ($apply && $real !== []) {
            $this->dispatch($manager, 'RegisterOpeningStock', [
                'counted_at' => CarbonImmutable::now('UTC')->subMinute()->format('Y-m-d\TH:i:s.v\Z'),
                'reason' => 'Stock initial repris des fiches du cabinet',
                'approval_id' => null,
                'lines' => $real,
            ], null, null, 'fiches-stock-ouverture');
        }

        return ['stock_lignes' => count($lines), 'stock_deja_enregistre' => $already];
    }

    /**
     * @param  array<string, mixed>  $data
     * @param  callable(string): void  $say
     * @return array<string, int>
     */
    private function patients(array $data, User $manager, string $clinicId, bool $apply, callable $say): array
    {
        $clinic = DB::table('clinics')->where('id', $clinicId)->first();
        $timezone = $clinic === null ? 'Africa/Douala' : (string) $clinic->timezone;
        $today = CivilDate::parse(CarbonImmutable::now($timezone)->format('Y-m-d'), 'today');
        if ($today === null) {
            throw new DomainException('Date du jour illisible.');
        }

        $patients = is_array($data['patients'] ?? null) ? $data['patients'] : [];
        $created = $known = $invalid = $unreadablePhones = 0;
        $position = 0;
        foreach ($patients as $patient) {
            $position++;
            if (! is_array($patient)) {
                continue;
            }
            $body = $this->patientBody($patient, $unreadablePhones);
            try {
                $columns = PatientIdentity::columns($body, $today);
            } catch (BusinessError $refused) {
                $invalid++;
                $this->failures[] = 'Patient '.($patient['cle'] ?? '?').' : '.$refused->getMessage();

                continue;
            }
            // Déjà connu : repris auparavant OU saisi à l'écran depuis la mise en service (même nom, même téléphone ou
            // tous deux sans téléphone) ; la fiche existante est gardée telle quelle, aucun doublon n'est créé.
            $query = DB::table('patient_records')->where('clinic_id', $clinicId)->where('name_search', $columns['name_search']);
            if ($columns['phone_primary_normalized'] === null) {
                $query->whereNull('phone_primary_normalized');
            } else {
                $query->where('phone_primary_normalized', $columns['phone_primary_normalized']);
            }
            if ($query->exists()) {
                $known++;

                continue;
            }
            if ($apply) {
                try {
                    $this->dispatch($manager, 'CreatePatient', $body, null, null, 'fiches-patient-'.($patient['cle'] ?? $position));
                } catch (BusinessError|DomainException $refused) {
                    $invalid++;
                    $this->failures[] = 'Patient '.($patient['cle'] ?? '?').' : '.$refused->getMessage();

                    continue;
                }
            }
            $created++;
            if ($position % 500 === 0) {
                $say("… {$position} patients traités sur ".count($patients));
            }
        }

        return ['patients_crees' => $created, 'patients_deja_connus' => $known, 'patients_refuses' => $invalid, 'telephones_illisibles' => $unreadablePhones];
    }

    /**
     * @param  array<string, mixed>  $patient
     * @return array<string, mixed>
     */
    private function patientBody(array $patient, int &$unreadablePhones): array
    {
        $primary = $this->phone($patient['tel'] ?? null);
        $secondary = $this->phone($patient['tel2'] ?? null);
        if (is_string($patient['tel'] ?? null) && $primary === null) {
            $unreadablePhones++;
        }

        return [
            'patient_id' => Ulid::generate(),
            'record_number_usage_id' => Ulid::generate(),
            'record_number' => null,
            'last_name' => (string) ($patient['nom'] ?? ''),
            'first_names' => is_string($patient['prenoms'] ?? null) ? $patient['prenoms'] : null,
            'sex' => in_array($patient['sexe'] ?? null, ['F', 'M'], true) ? $patient['sexe'] : 'UNKNOWN',
            'birth_date' => null,
            'birth_date_missing_reason' => self::BIRTH_REASON,
            'phone_primary' => $primary,
            'phone_secondary' => $secondary,
            'phone_missing_reason' => $primary === null ? (is_string($patient['tel'] ?? null) ? self::PHONE_UNREADABLE : self::PHONE_REASON) : null,
            'address' => null,
            'profession' => null,
            'guardian_contact' => null,
            'legacy_record' => true,
            'first_known_visit_on' => is_string($patient['premiere_visite'] ?? null) ? $patient['premiere_visite'] : null,
            'first_visit_certified' => false,
            'legacy_record_number' => null,
        ];
    }

    private function phone(mixed $value): ?string
    {
        if (! is_string($value) || $value === '') {
            return null;
        }
        try {
            return Text::phone($value, 'phone_primary') === null ? null : $value;
        } catch (RuleViolation) {
            return null;
        }
    }

    /**
     * @param  array<string, mixed>  $data
     * @return list<array<string, mixed>>
     */
    private function items(array $data): array
    {
        $items = is_array($data['catalogue'] ?? null) ? $data['catalogue'] : [];

        return array_values(array_filter($items, 'is_array'));
    }

    /**
     * @param  array<string, mixed>  $item
     * @return array<string, mixed>
     */
    private function itemFields(array $item): array
    {
        $unit = (string) ($item['unit_code'] ?? 'UNIT');
        $stocked = ($item['stock_mode'] ?? 'NONE') === 'STOCKED';

        return [
            'reference' => (string) $item['reference'],
            'category_code' => (string) $item['category_code'],
            'name' => (string) $item['name'],
            'brand' => null,
            'model' => null,
            'unit_code' => $unit,
            'quantity_integer_only' => $unit !== 'SERVICE',
            'sale_price' => (int) $item['sale_price'],
            'purchase_cost' => null,
            'tax_rule_id' => null,
            'stock_mode' => (string) ($item['stock_mode'] ?? 'NONE'),
            'requires_expiry' => false,
            'low_stock_threshold' => null,
            'expiry_alert_days' => null,
            'active' => true,
            'public_visibility' => false,
            '_stocked' => $stocked,
        ];
    }

    /**
     * Champs complets d'un article existant, tels qu'`UpdateCatalogItem` les attend (rien n'est perdu à la mise à jour).
     *
     * @return array<string, mixed>
     */
    private function currentFields(stdClass $row): array
    {
        return [
            'reference' => (string) $row->reference, 'category_code' => (string) $row->category_code, 'name' => (string) $row->name,
            'brand' => $row->brand, 'model' => $row->model, 'unit_code' => (string) $row->unit_code,
            'quantity_integer_only' => (bool) $row->quantity_integer_only, 'sale_price' => (int) $row->sale_price,
            'purchase_cost' => $row->purchase_cost === null ? null : (int) $row->purchase_cost,
            'tax_rule_id' => $row->tax_rule_id === null ? null : (string) $row->tax_rule_id,
            'stock_mode' => (string) $row->stock_mode, 'requires_expiry' => (bool) $row->requires_expiry,
            'low_stock_threshold' => $row->low_stock_threshold === null ? null : (string) $row->low_stock_threshold,
            'expiry_alert_days' => $row->expiry_alert_days === null ? null : (int) $row->expiry_alert_days,
            'active' => (bool) $row->active, 'public_visibility' => (bool) $row->public_visibility,
        ];
    }

    /**
     * @param  array<string, mixed>  $fields
     */
    private function sameItem(stdClass $current, array $fields): bool
    {
        return (string) $current->name === $fields['name']
            && (string) $current->category_code === $fields['category_code']
            && (string) $current->unit_code === $fields['unit_code']
            && (int) $current->sale_price === $fields['sale_price']
            && (string) $current->stock_mode === $fields['stock_mode']
            && (bool) $current->active === true;
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function dispatch(User $manager, string $name, array $payload, ?string $entityId, ?int $expectedVersion, string $correlation): void
    {
        unset($payload['_stocked']);
        $this->bus->dispatch(
            new Command($name, $payload, $entityId, $expectedVersion),
            CommandContext::direct($manager, $correlation.'-'.substr(Ulid::generate(), -8)),
            Ulid::generate(),
        );
    }
}
