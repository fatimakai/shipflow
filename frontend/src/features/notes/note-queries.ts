import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"

import type {
  CreateNoteDto,
  OrganizationResponseDto,
  UpdateNoteDto,
} from "@/api/generated"
import { hasOrganizationCapability } from "@/features/organizations/organization-capabilities"
import { organizationKeys } from "@/features/organizations/organization-queries"

import { noteApi } from "./note-api"

export const NOTE_PAGE_SIZE = 20

export const noteKeys = {
  detail: (organizationId: string | null, noteId: string) =>
    [...noteKeys.scope(organizationId), "detail", noteId] as const,
  list: (organizationId: string | null, page: number) =>
    [...noteKeys.scope(organizationId), "list", page] as const,
  scope: (organizationId: string | null) =>
    [...organizationKeys.scope(organizationId ?? "none"), "notes"] as const,
  status: (organizationId: string | null) =>
    [...noteKeys.scope(organizationId), "status"] as const,
}

/**
 * Notes usage and whether they are searchable. The request fails with 404 where
 * notes are unavailable, which is how the menu and the routes know.
 */
export function useNotesStatus(organization: OrganizationResponseDto | null) {
  const organizationId = organization?.id ?? null
  const allowed = hasOrganizationCapability(organization, "note:read")

  return useQuery({
    enabled: allowed && organizationId !== null,
    queryKey: noteKeys.status(organizationId),
    queryFn: () => noteApi.status(organizationId!),
    // Availability only changes with a deployment, so never retry.
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
}

export function useNotes(organizationId: string | null, page: number) {
  return useQuery({
    enabled: organizationId !== null,
    queryKey: noteKeys.list(organizationId, page),
    queryFn: () =>
      noteApi.list(organizationId!, { limit: NOTE_PAGE_SIZE, page }),
    placeholderData: keepPreviousData,
  })
}

export function useNote(organizationId: string | null, noteId: string) {
  return useQuery({
    enabled: organizationId !== null && noteId !== "",
    queryKey: noteKeys.detail(organizationId, noteId),
    queryFn: () => noteApi.get(organizationId!, noteId),
    retry: false,
  })
}

export function useNoteActions(organizationId: string) {
  const queryClient = useQueryClient()
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: noteKeys.scope(organizationId),
    })

  return {
    create: useMutation({
      mutationFn: (body: CreateNoteDto) => noteApi.create(organizationId, body),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: (noteId: string) => noteApi.delete(organizationId, noteId),
      onSuccess: (_result, noteId) => {
        queryClient.removeQueries({
          queryKey: noteKeys.detail(organizationId, noteId),
        })
        return refresh()
      },
    }),
    reindex: useMutation({
      mutationFn: (noteId: string) => noteApi.reindex(organizationId, noteId),
      onSuccess: refresh,
    }),
    update: useMutation({
      mutationFn: ({ noteId, body }: { noteId: string; body: UpdateNoteDto }) =>
        noteApi.update(organizationId, noteId, body),
      onSuccess: refresh,
    }),
  }
}
