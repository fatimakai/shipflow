import { apiClient } from "@/api/api-client"
import type {
  CreateNoteDto,
  NoteListResponseDto,
  NoteMessageResponseDto,
  NoteResponseDto,
  NotesStatusResponseDto,
  UpdateNoteDto,
} from "@/api/generated"

function notesPath(organizationId: string) {
  return `/organizations/${encodeURIComponent(organizationId)}/notes`
}

function notePath(organizationId: string, noteId: string) {
  return `${notesPath(organizationId)}/${encodeURIComponent(noteId)}`
}

export const noteApi = {
  create: (organizationId: string, body: CreateNoteDto) =>
    apiClient.post<NoteResponseDto>(notesPath(organizationId), {
      auth: true,
      json: body,
    }),
  delete: (organizationId: string, noteId: string) =>
    apiClient.delete<NoteMessageResponseDto>(notePath(organizationId, noteId), {
      auth: true,
    }),
  get: (organizationId: string, noteId: string) =>
    apiClient.get<NoteResponseDto>(notePath(organizationId, noteId), {
      auth: true,
    }),
  list: (organizationId: string, options: { limit: number; page: number }) => {
    const query = new URLSearchParams({
      limit: String(options.limit),
      page: String(options.page),
    })
    return apiClient.get<NoteListResponseDto>(
      `${notesPath(organizationId)}?${query.toString()}`,
      { auth: true }
    )
  },
  reindex: (organizationId: string, noteId: string) =>
    apiClient.post<NoteResponseDto>(
      `${notePath(organizationId, noteId)}/reindex`,
      { auth: true }
    ),
  status: (organizationId: string) =>
    apiClient.get<NotesStatusResponseDto>(
      `${notesPath(organizationId)}/status`,
      { auth: true }
    ),
  update: (organizationId: string, noteId: string, body: UpdateNoteDto) =>
    apiClient.patch<NoteResponseDto>(notePath(organizationId, noteId), {
      auth: true,
      json: body,
    }),
}
