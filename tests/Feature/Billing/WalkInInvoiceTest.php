<?php

namespace Tests\Feature\Billing;

use App\Domain\Shared\Ulid;
use Illuminate\Support\Facades\DB;
use Tests\Support\BillingFixtures;
use Tests\Support\MigratedDatabase;
use Tests\TestCase;

/**
 * Ventes aux clients ponctuels (hors `patient_records`) sur MySQL réel :
 *  - création d'un brouillon multi-articles (stocké + non stocké) avec nom obligatoire et téléphone facultatif ;
 *  - aucun dossier patient créé dans `patient_records` ;
 *  - modification du brouillon, émission avec acompte puis encaissement du solde ;
 *  - snapshot figé (`walk_in: true`, `patient_id: null`, `record_number: null`) conforme aux contrats ;
 *  - exclusion de `vw_patient_account_balances` mais inclusion dans `vw_invoice_balances` ;
 *  - refus des combinaisons invalides (ni patient ni client ponctuel, les deux à la fois, visite).
 * Données fictives.
 */
final class WalkInInvoiceTest extends TestCase
{
    use BillingFixtures;
    use MigratedDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->bootBilling();
    }

    protected function tearDown(): void
    {
        $this->resetClock();
        parent::tearDown();
    }

    public function test_vente_client_ponctuel_complete_sans_creer_de_dossier_patient(): void
    {
        $patientsBefore = DB::table('patient_records')->count();
        $this->seedPosition($this->item['frame'], '5.000');
        $sessionId = $this->ensureOpenCashSession($this->cashier);

        $invoiceId = Ulid::generate();
        $createBody = [
            'expected_version' => null,
            'invoice_id' => $invoiceId,
            'patient_id' => null,
            'walk_in_customer_name' => 'Client Comptoir Fictif',
            'walk_in_customer_phone' => null,
            'visit_id' => null,
            'due_date' => null,
            'lines' => [
                $this->line($this->item['frame'], '1', 1),
                $this->line($this->item['exam'], '1', 2),
            ],
        ];

        $created = $this->write('POST', '/api/v1/invoices', $createBody, $this->cashier);
        $created->assertCreated()
            ->assertJsonPath('data.id', $invoiceId)
            ->assertJsonPath('data.patient_id', null)
            ->assertJsonPath('data.walk_in_customer_name', 'Client Comptoir Fictif')
            ->assertJsonPath('data.walk_in_customer_phone', null)
            ->assertJsonPath('data.status', 'DRAFT')
            ->assertJsonPath('data.total_gross', 55000);
        $this->assertMatchesContract($created, 'schemas/resources/billing.json#/$defs/InvoiceResponse');
        $this->assertSame($patientsBefore, DB::table('patient_records')->count());

        // Modification du brouillon : ajout du téléphone facultatif.
        $updated = $this->write('PATCH', '/api/v1/invoices/'.$invoiceId, [
            'expected_version' => 1,
            'invoice_id' => $invoiceId,
            'visit_id' => null,
            'due_date' => null,
            'walk_in_customer_name' => 'Client Comptoir Fictif',
            'walk_in_customer_phone' => '+237 699 00 11 22',
            'lines' => $createBody['lines'],
        ], $this->cashier);
        $updated->assertOk()
            ->assertJsonPath('data.draft_version', 2)
            ->assertJsonPath('data.walk_in_customer_phone', '+237 699 00 11 22');

        // Émission avec acompte de 20 000 FCFA en espèces.
        $issued = $this->write('POST', '/api/v1/invoices/'.$invoiceId.'/issue', $this->issueBody($invoiceId, 2, 55000, [
            'initial_payment' => [
                'amount' => 20000,
                'method' => 'CASH',
                'reference' => null,
                'cash_session_id' => $sessionId,
            ],
        ]), $this->cashier);
        $issued->assertOk()
            ->assertJsonPath('data.status', 'ISSUED')
            ->assertJsonPath('data.patient_id', null)
            ->assertJsonPath('data.walk_in_customer_name', 'Client Comptoir Fictif')
            ->assertJsonPath('data.walk_in_customer_phone', '+237 699 00 11 22')
            ->assertJsonPath('data.patient_snapshot.patient_id', null)
            ->assertJsonPath('data.patient_snapshot.record_number', null)
            ->assertJsonPath('data.patient_snapshot.last_name', 'Client Comptoir Fictif')
            ->assertJsonPath('data.patient_snapshot.walk_in', true)
            ->assertJsonPath('data.patient_snapshot.phone', '+237 699 00 11 22')
            ->assertJsonPath('data.balance.paid_net', 20000)
            ->assertJsonPath('data.balance.balance_due', 35000);
        $this->assertMatchesContract($issued, 'schemas/resources/billing.json#/$defs/InvoiceResponse');

        // Encaissement du solde (35 000 FCFA) et lecture du reçu figé.
        $pay = $this->write('POST', '/api/v1/invoices/'.$invoiceId.'/payments', $this->paymentBody($invoiceId, 2, 35000, 'CASH', [
            'cash_session_id' => $sessionId,
        ]), $this->cashier);
        $pay->assertCreated()
            ->assertJsonPath('data.balance.paid_net', 55000)
            ->assertJsonPath('data.balance.balance_due', 0);

        $receiptId = (string) $pay->json('data.receipt_id');
        $receipt = $this->read('/api/v1/receipts/'.$receiptId, $this->cashier);
        $receipt->assertOk()
            ->assertJsonPath('data.snapshot.patient.last_name', 'Client Comptoir Fictif')
            ->assertJsonPath('data.snapshot.patient.walk_in', true)
            ->assertJsonPath('data.snapshot.patient.patient_id', null);
        $this->assertMatchesContract($receipt, 'schemas/resources/billing.json#/$defs/ReceiptResponse');

        // Liste des ventes : identité du client ponctuel exposée sans patient.
        $list = $this->read('/api/v1/invoices', $this->cashier);
        $list->assertOk()
            ->assertJsonPath('data.0.id', $invoiceId)
            ->assertJsonPath('data.0.patient', null)
            ->assertJsonPath('data.0.walk_in_customer_name', 'Client Comptoir Fictif')
            ->assertJsonPath('data.0.walk_in_customer_phone', '+237 699 00 11 22');
        $this->assertMatchesContract($list, 'schemas/resources/billing.json#/$defs/InvoicePage');

        // Vues SQL : incluse dans vw_invoice_balances, exclue de vw_patient_account_balances.
        $this->assertTrue(DB::table('vw_invoice_balances')->where('invoice_id', $invoiceId)->exists());
        $this->assertFalse(DB::table('vw_patient_account_balances')->whereNull('patient_id')->exists());
        $this->assertSame($patientsBefore, DB::table('patient_records')->count());

        // Rapports financiers et Caisse du jour : la vente client ponctuel compte dans le CA et les encaissements.
        $today = '2026-10-22';
        $financial = $this->read('/api/v1/reports/financial?from='.$today.'&to='.$today, $this->manager)->assertOk();
        $financial->assertJsonPath('data.revenue.issued.count', 1)
            ->assertJsonPath('data.revenue.issued.total_gross', 55000)
            ->assertJsonPath('data.revenue.net', 55000)
            ->assertJsonPath('data.collections.net_total', 55000)
            ->assertJsonPath('data.receivables.amount_due', 0);

        $cashDay = $this->read('/api/v1/reports/cash-day?date='.$today, $this->manager)->assertOk();
        $cashDay->assertJsonPath('data.issued.count', 1)
            ->assertJsonPath('data.issued.total_gross', 55000)
            ->assertJsonPath('data.net_total', 55000)
            ->assertJsonPath('data.outstanding.amount_due', 0);
    }

    public function test_refuse_les_combinaisons_invalides_client_ponctuel(): void
    {
        // Ni patient ni client ponctuel.
        $neither = $this->write('POST', '/api/v1/invoices', [
            'expected_version' => null,
            'invoice_id' => Ulid::generate(),
            'patient_id' => null,
            'walk_in_customer_name' => null,
            'walk_in_customer_phone' => null,
            'visit_id' => null,
            'due_date' => null,
            'lines' => [$this->line($this->item['exam'], '1', 1)],
        ], $this->cashier);
        $neither->assertStatus(422);

        // Patient ET client ponctuel à la fois.
        $both = $this->write('POST', '/api/v1/invoices', [
            'expected_version' => null,
            'invoice_id' => Ulid::generate(),
            'patient_id' => $this->patientId,
            'walk_in_customer_name' => 'Client Ambigu',
            'walk_in_customer_phone' => null,
            'visit_id' => null,
            'due_date' => null,
            'lines' => [$this->line($this->item['exam'], '1', 1)],
        ], $this->cashier);
        $both->assertStatus(422);

        // Client ponctuel avec visite.
        $withVisit = $this->write('POST', '/api/v1/invoices', [
            'expected_version' => null,
            'invoice_id' => Ulid::generate(),
            'patient_id' => null,
            'walk_in_customer_name' => 'Client Visite',
            'walk_in_customer_phone' => null,
            'visit_id' => Ulid::generate(),
            'due_date' => null,
            'lines' => [$this->line($this->item['exam'], '1', 1)],
        ], $this->cashier);
        $withVisit->assertStatus(422);
    }
}
