import { Module } from '@nestjs/common';
import { MigrationModule } from '../migration/migration.module';
import { DisposalAuthorityService } from './authority.service';
import { AuthorityFileLoadService } from './authority-load.service';
import { SentencingService } from './sentencing.service';
import { SentenceBackfillService } from './sentence-backfill.service';
import { ResentenceService } from './resentence.service';
import { DisposalLoaders } from './disposal.loaders';
import { DisposalController } from './disposal.controller';
import { TypeMappingService } from './type-mapping.service';
import { TypeMappingController } from './type-mapping.controller';
import { RecordsCutoverService } from './records-cutover.service';
import { RecordDisposalService } from './record-disposal.service';
import { RecordDisposalController } from './record-disposal.controller';
import { OutcomeFactService } from './outcome-fact.service';
import { OutcomeSentencingService } from './outcome-sentencing.service';
import { OutcomeController } from './outcome.controller';

/**
 * Sentencing and disposal. See db/migrations/0215_disposal_authorities.sql for
 * why a council without an EDRMS needs this and why no disposal class ships
 * with a value in it, and db/migrations/0216_disposal_sentencing.sql for why the
 * arithmetic of a due date lives in the database rather than here.
 *
 * ---- Why it imports MigrationModule ----------------------------------------
 * The class list of an authority arrives as a CSV, and every property that makes
 * a council data load survivable — chunked upload, dry run, per-row errors, a
 * re-run that upserts, a revert — already exists in MigrationBatchService. So
 * the two disposal datasets are ordinary LoaderDefinitions and are registered
 * here, through the public `MigrationLoaders.register()`, rather than being
 * added to migration/loaders.ts. The dependency points ONE way: disposal knows
 * about migration, migration knows nothing about disposal, and a council that
 * never runs a cutover still gets the loader because the wizard is only one door
 * onto it.
 *
 * JobService, JobRegistry and MaintenanceService come from JobsModule, which is
 * @Global — bulk sentencing is drained by the same worker as everything else and
 * its recompute rides the ordinary maintenance tick.
 *
 * ---- The other half --------------------------------------------------------
 * The DISPOSAL RUN — the due list, holds enforcement, propose / authorise /
 * execute, and the register that outlives the records — lives in ./run and
 * registers its own providers and controller. Nothing in this file reaches into
 * it: a run reads the sentences this module writes, through the database, which
 * is the only coupling either half needs.
 */
@Module({
  imports: [MigrationModule],
  controllers: [DisposalController, TypeMappingController, RecordDisposalController, OutcomeController],
  providers: [
    DisposalAuthorityService,
    // The Disposal Authorities screen's own door onto a published export: the
    // walked load, whose preview is the load itself rolled back. It shares the
    // one parser and the one writer with the migration loader below, so the two
    // doors cannot come to disagree about what loading an authority does.
    AuthorityFileLoadService,
    SentencingService,
    SentenceBackfillService,
    ResentenceService,
    // Record type -> classification / schedule / EDRMS record type. It depends on
    // ResentenceService rather than carrying its own comparison, because changing
    // a mapping and replacing a superseded authority move a corpus between
    // classes in exactly the same way and must refuse to shorten a retention for
    // exactly the same reasons. One rule, one implementation.
    TypeMappingService,
    // THE RECORDS STEP OF THE CUTOVER WIZARD, and the records half of the
    // go-live checklist. It READS through TypeMappingService rather than round
    // the back of it — a step that counted "mapped" its own way could tell a
    // council it had finished while the sentencing pass went on leaving
    // documents behind — and it writes nothing at all: every mapping still goes
    // through POST /api/disposal/mapping, with its shortening gate.
    //
    // It registers its checklist group with MigrationReadinessService on init,
    // through that module's public seam, exactly as DisposalLoaders registers
    // the four disposal datasets with MigrationLoaders. The dependency points
    // one way: disposal knows about migration, migration knows nothing about
    // disposal, and a build without this module simply has no records group.
    RecordsCutoverService,
    // What ONE business record is filed as, on the record's own screen — and the
    // per-document override that goes with it. It reads the same resolution the
    // sentencing pass uses (disposal.class_for_record) and reuses
    // SentencingService and ResentenceService rather than carrying a second
    // opinion about what a manual sentence is or about what "shorter" means.
    RecordDisposalService,
    // THE CLASS FOLLOWS THE OUTCOME. FA450 classes development applications by
    // what HAPPENED to them — refused, approved subdivision, lapsed, significant
    // — and none of that is knowable at lodgement, so the type mapping is the
    // sentence at lodgement and these re-sentence the file when the outcome is
    // known. OutcomeFactService publishes the fact vocabulary the way
    // FileRegistryService publishes the containment registry; the sentencing
    // service reuses ResentenceService's comparison and the shared re-sentence
    // SET clause rather than carrying a second opinion about either.
    OutcomeFactService,
    OutcomeSentencingService,
    DisposalLoaders,
  ],
  exports: [DisposalAuthorityService, AuthorityFileLoadService, SentencingService, SentenceBackfillService, ResentenceService,
            TypeMappingService, RecordDisposalService,
            // Exported because the registers that HAVE outcomes fire this when
            // one happens: PlanningModule on determination, withdrawal and
            // lapse, PermitsModule when a permit reaches a final state. The
            // dependency points one way — disposal knows nothing about either.
            OutcomeSentencingService, OutcomeFactService],
})
export class DisposalModule {}
