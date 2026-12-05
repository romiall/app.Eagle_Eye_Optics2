<?php

use App\Support\Schema\BaselineInstaller;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Permet les ventes à un client ponctuel (hors `patient_records`) sur `invoices` et `invoice_lines` :
 *  - `invoices.patient_id` et `invoice_lines.patient_id` deviennent nullables ;
 *  - ajout de `invoices.walk_in_customer_name` (VARCHAR 180, nullable) et `invoices.walk_in_customer_phone` (VARCHAR 32, nullable) ;
 *  - invariants CHECK : exactement l'un de `patient_id` ou `walk_in_customer_name` est renseigné ; une vente ponctuelle
 *    n'a ni visite, ni devis, ni origine `LEGACY_BALANCE`, ni prescription ;
 *  - `vw_patient_account_balances` exclut les factures sans `patient_id`.
 *
 * Idempotent : sur une base neuve installée depuis la baseline à jour (`walk_in_customer_name` déjà présent), ne fait rien.
 */
return new class extends Migration
{
    public function up(): void
    {
        $connectionName = $this->getConnection();
        if (Schema::connection($connectionName)->hasColumn('invoices', 'walk_in_customer_name')) {
            return;
        }

        $db = DB::connection($connectionName);

        // Sur MySQL 8 les ULID sont en CHAR(26) ; sous MariaDB InnoDB les convertit parfois en VARCHAR(26).
        $idColumn = $db->selectOne(
            "SELECT COLUMN_TYPE AS col_type
             FROM information_schema.columns
             WHERE table_schema = DATABASE() AND table_name = 'patient_records' AND column_name = 'id'"
        );
        $ulidType = strtoupper((string) ($idColumn->col_type ?? 'CHAR(26)'));
        if (! in_array($ulidType, ['CHAR(26)', 'VARCHAR(26)'], true)) {
            $ulidType = 'CHAR(26)';
        }

        // 1. Retirer temporairement les clés étrangères pointant sur patient_id de invoices / invoice_lines.
        $db->unprepared('ALTER TABLE `workshop_orders` DROP FOREIGN KEY `fk_workshop_orders_01`');
        $db->unprepared('ALTER TABLE `legacy_balance_imports` DROP FOREIGN KEY `fk_legacy_balance_imports_01`');
        $db->unprepared('ALTER TABLE `visits` DROP FOREIGN KEY `fk_visits_01`');
        $db->unprepared('
            ALTER TABLE `invoice_lines`
              DROP FOREIGN KEY `fk_invoice_lines_01`,
              DROP FOREIGN KEY `fk_invoice_lines_02`,
              DROP FOREIGN KEY `fk_invoice_lines_04`,
              DROP CONSTRAINT `ck_invoice_lines_07`,
              DROP CONSTRAINT `ck_invoice_lines_08`,
              DROP CONSTRAINT `ck_invoice_lines_09`,
              DROP CONSTRAINT `ck_invoice_lines_10`,
              DROP CONSTRAINT `ck_invoice_lines_11`
        ');
        $db->unprepared('
            ALTER TABLE `invoices`
              DROP FOREIGN KEY `fk_invoices_01`,
              DROP FOREIGN KEY `fk_invoices_03`,
              DROP CONSTRAINT `ck_invoices_04`,
              DROP CONSTRAINT `ck_invoices_05`,
              DROP CONSTRAINT `ck_invoices_06`,
              DROP CONSTRAINT `ck_invoices_07`,
              DROP CONSTRAINT `ck_invoices_08`,
              DROP CONSTRAINT `ck_invoices_09`,
              DROP CONSTRAINT `ck_invoices_10`,
              DROP CONSTRAINT `ck_invoices_11`
        ');

        // 2. Modifier invoices et invoice_lines (colonnes + contraintes CHECK alignées sur 01_schema.sql).
        $db->unprepared("
            ALTER TABLE `invoices`
              MODIFY COLUMN `patient_id` {$ulidType} CHARACTER SET ascii COLLATE ascii_bin NULL,
              ADD COLUMN `walk_in_customer_name` VARCHAR(180) NULL AFTER `patient_id`,
              ADD COLUMN `walk_in_customer_phone` VARCHAR(32) NULL AFTER `walk_in_customer_name`,
              ADD CONSTRAINT `ck_invoices_04` CHECK ((patient_id IS NOT NULL) + (walk_in_customer_name IS NOT NULL) = 1),
              ADD CONSTRAINT `ck_invoices_05` CHECK (walk_in_customer_phone IS NULL OR walk_in_customer_name IS NOT NULL),
              ADD CONSTRAINT `ck_invoices_06` CHECK (patient_id IS NOT NULL OR (visit_id IS NULL AND quote_id IS NULL AND origin = 'NATIVE')),
              ADD CONSTRAINT `ck_invoices_07` CHECK (`status` IN ('DRAFT','ISSUED','ABANDONED')),
              ADD CONSTRAINT `ck_invoices_08` CHECK (`total_gross` BETWEEN 0 AND 1000000000000),
              ADD CONSTRAINT `ck_invoices_09` CHECK (`origin` IN ('NATIVE','LEGACY_BALANCE')),
              ADD CONSTRAINT `ck_invoices_10` CHECK (`legacy_opening_balance` BETWEEN 0 AND 1000000000000),
              ADD CONSTRAINT `ck_invoices_11` CHECK (id <> '00000000000000000000000000'),
              ADD CONSTRAINT `ck_invoices_12` CHECK (`patient_snapshot` IS NULL OR JSON_TYPE(`patient_snapshot`) = 'OBJECT'),
              ADD CONSTRAINT `ck_invoices_13` CHECK (`clinic_snapshot` IS NULL OR JSON_TYPE(`clinic_snapshot`) = 'OBJECT'),
              ADD CONSTRAINT `ck_invoices_14` CHECK (`tax_snapshot` IS NULL OR JSON_TYPE(`tax_snapshot`) = 'OBJECT')
        ");

        $db->unprepared("
            ALTER TABLE `invoice_lines`
              MODIFY COLUMN `patient_id` {$ulidType} CHARACTER SET ascii COLLATE ascii_bin NULL,
              ADD CONSTRAINT `ck_invoice_lines_07` CHECK (prescription_id IS NULL OR patient_id IS NOT NULL),
              ADD CONSTRAINT `ck_invoice_lines_08` CHECK (`unit_price_gross` BETWEEN 0 AND 1000000000000),
              ADD CONSTRAINT `ck_invoice_lines_09` CHECK (`discount_gross` BETWEEN 0 AND 1000000000000),
              ADD CONSTRAINT `ck_invoice_lines_10` CHECK (`line_total_gross` BETWEEN 0 AND 1000000000000),
              ADD CONSTRAINT `ck_invoice_lines_11` CHECK (`tax_amount` BETWEEN 0 AND 1000000000000),
              ADD CONSTRAINT `ck_invoice_lines_12` CHECK (id <> '00000000000000000000000000')
        ");

        // 3. Rétablir toutes les clés étrangères avec leurs noms canoniques.
        $db->unprepared('
            ALTER TABLE `invoices`
              ADD CONSTRAINT `fk_invoices_01` FOREIGN KEY (`clinic_id`, `visit_id`, `patient_id`) REFERENCES `visits` (`clinic_id`, `id`, `patient_id`),
              ADD CONSTRAINT `fk_invoices_03` FOREIGN KEY (`clinic_id`, `patient_id`) REFERENCES `patient_records` (`clinic_id`, `id`)
        ');
        $db->unprepared('
            ALTER TABLE `invoice_lines`
              ADD CONSTRAINT `fk_invoice_lines_01` FOREIGN KEY (`clinic_id`, `invoice_id`, `patient_id`) REFERENCES `invoices` (`clinic_id`, `id`, `patient_id`),
              ADD CONSTRAINT `fk_invoice_lines_02` FOREIGN KEY (`clinic_id`, `prescription_id`, `patient_id`) REFERENCES `optical_prescriptions` (`clinic_id`, `id`, `patient_id`),
              ADD CONSTRAINT `fk_invoice_lines_04` FOREIGN KEY (`clinic_id`, `patient_id`) REFERENCES `patient_records` (`clinic_id`, `id`)
        ');
        $db->unprepared('
            ALTER TABLE `visits`
              ADD CONSTRAINT `fk_visits_01` FOREIGN KEY (`clinic_id`, `exam_invoice_id`, `id`, `patient_id`) REFERENCES `invoices` (`clinic_id`, `id`, `visit_id`, `patient_id`)
        ');
        $db->unprepared('
            ALTER TABLE `legacy_balance_imports`
              ADD CONSTRAINT `fk_legacy_balance_imports_01` FOREIGN KEY (`clinic_id`, `invoice_id`, `patient_id`) REFERENCES `invoices` (`clinic_id`, `id`, `patient_id`)
        ');
        $db->unprepared('
            ALTER TABLE `workshop_orders`
              ADD CONSTRAINT `fk_workshop_orders_01` FOREIGN KEY (`clinic_id`, `invoice_line_id`, `patient_id`) REFERENCES `invoice_lines` (`clinic_id`, `id`, `patient_id`)
        ');

        // 4. Mettre à jour la vue des soldes patients pour ne pas grouper les ventes ponctuelles (patient_id NULL).
        $db->unprepared('
            CREATE OR REPLACE SQL SECURITY INVOKER VIEW vw_patient_account_balances AS
            SELECT clinic_id,patient_id,COUNT(*) AS invoice_count,
                   SUM(amount_due) AS amount_due,SUM(refundable_credit) AS refundable_credit
            FROM vw_invoice_balances WHERE patient_id IS NOT NULL GROUP BY clinic_id,patient_id
        ');
    }

    public function down(): void
    {
        BaselineInstaller::refuseRollback('invoices_walk_in_customers');
    }
};
