import { Module } from '@nestjs/common';
import { AiCoreModule } from '../ai/ai-core.module';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { NoteIngestService } from './note-ingest.service';
import { NoteRetrievalService } from './note-retrieval.service';
import { NotesAvailabilityGuard } from './notes-availability';
import { NotesController } from './notes.controller';
import { NotesService } from './notes.service';

@Module({
  imports: [AiCoreModule, AuthModule, AuthorizationModule],
  controllers: [NotesController],
  providers: [
    NotesService,
    NoteIngestService,
    NoteRetrievalService,
    NotesAvailabilityGuard,
  ],
  exports: [NoteRetrievalService],
})
export class NotesModule {}
