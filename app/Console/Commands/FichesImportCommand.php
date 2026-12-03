<?php

namespace App\Console\Commands;

use App\Domain\Access\ClinicContext;
use App\Domain\Shared\BusinessError;
use App\Models\User;
use App\Support\Fiches\FichesImporter;
use DomainException;
use Illuminate\Console\Attributes\Description;
use Illuminate\Console\Attributes\Signature;
use Illuminate\Console\Command;
use JsonException;

/**
 * Reprise des fiches du cabinet : catalogue réel (les articles absents des fiches sont désactivés), stock d'ouverture,
 * patients et catégories de dépenses. Le fichier vient de `tools/import/normaliser-fiches.py` et reste HORS du dépôt
 * (noms et téléphones réels).
 * Simulation par défaut : rien n'est écrit sans `--appliquer`. Les écritures passent par le chemin central de commandes,
 * au nom du compte de la gérante (mêmes droits, même audit que par l'écran).
 */
#[Signature('eeo:fiches:import {fichier : JSON produit hors dépôt par tools/import/normaliser-fiches.py} {--login= : identifiant du compte de la gérante} {--etapes=catalogue,stock,patients,categories : étapes à jouer} {--appliquer : écrire pour de bon (sans cette option, simulation)}')]
#[Description('Reprend le catalogue réel, le stock d\'ouverture, les patients et les catégories de dépenses des fiches du cabinet (simulation par défaut)')]
final class FichesImportCommand extends Command
{
    public function handle(ClinicContext $clinics, FichesImporter $importer): int
    {
        $path = $this->argument('fichier');
        if (! is_string($path) || ! is_file($path)) {
            $this->components->error('Fichier introuvable : '.(is_string($path) ? $path : '(aucun)'));

            return self::FAILURE;
        }

        try {
            $data = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException $unreadable) {
            $this->components->error('Fichier illisible (JSON attendu) : '.$unreadable->getMessage());

            return self::FAILURE;
        }
        if (! is_array($data) || ($data['version'] ?? null) !== 1) {
            $this->components->error('Fichier non reconnu : version 1 attendue (produit par tools/import/normaliser-fiches.py).');

            return self::FAILURE;
        }

        $stepsOption = $this->option('etapes');
        $steps = is_string($stepsOption) ? array_values(array_filter(array_map('trim', explode(',', $stepsOption)), static fn (string $step): bool => $step !== '')) : [];
        $unknown = array_diff($steps, FichesImporter::STEPS);
        if ($steps === [] || $unknown !== []) {
            $this->components->error('Étapes admises : '.implode(', ', FichesImporter::STEPS).'.');

            return self::FAILURE;
        }

        $login = $this->option('login');
        if (! is_string($login) || $login === '') {
            $this->components->error('Indiquez le compte de la gérante : --login=<identifiant>.');

            return self::FAILURE;
        }

        try {
            $manager = User::query()->where('clinic_id', $clinics->configuredClinicId())->where('login', $login)->where('active', true)->first();
            if (! $manager instanceof User) {
                throw new DomainException('Le compte « '.$login.' » est introuvable ou désactivé dans le cabinet.');
            }

            $apply = (bool) $this->option('appliquer');
            $this->components->info($apply ? 'Reprise EN ÉCRITURE (étapes : '.implode(', ', $steps).').' : 'Simulation : rien n\'est écrit. Ajoutez --appliquer pour écrire.');
            $report = $importer->run($data, $manager, $apply, $steps, function (string $line): void {
                $this->line('  '.$line);
            });
        } catch (BusinessError|DomainException $refused) {
            $this->components->error($refused->getMessage());

            return self::FAILURE;
        }

        $failures = $report['echecs'];
        unset($report['echecs']);
        $this->newLine();
        foreach ($report as $label => $count) {
            $this->components->twoColumnDetail(str_replace('_', ' ', (string) $label), (string) (is_array($count) ? count($count) : $count));
        }
        if (is_array($failures) && $failures !== []) {
            $this->components->warn(count($failures).' refus ou échec (20 premiers) :');
            foreach (array_slice($failures, 0, 20) as $failure) {
                $this->line('  '.$failure);
            }

            return self::FAILURE;
        }

        return self::SUCCESS;
    }
}
