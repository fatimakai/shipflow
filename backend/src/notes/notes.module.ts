import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { AuthorizationModule } from '../authorization/authorization.module';
import { NotesAvailabilityGuard } from './notes-availability';
import { NotesController } from './notes.controller';
import { NotesService } from './notes.service';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [NotesController],
  providers: [NotesService, NotesAvailabilityGuard],
})
export class NotesModule {}
