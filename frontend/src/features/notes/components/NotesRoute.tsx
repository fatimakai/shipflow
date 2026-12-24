import { Navigate, Outlet } from "react-router-dom"

import { PageLoading } from "@/components/layout/PageLoading"
import { useActiveOrganization } from "@/features/organizations/organization-queries"
import { isApiError } from "@/api/api-error"

import { useNotesStatus } from "../note-queries"

/**
 * The notes pages exist only where the backend says notes do, and for members
 * who may read them. Any other failure is left to the page to report.
 */
export function NotesRoute() {
  const organization = useActiveOrganization()
  const status = useNotesStatus(organization)

  if (status.isLoading) return <PageLoading />

  const missing = isApiError(status.error) && status.error.statusCode === 404
  const mayRead = organization?.currentUserCapabilities.includes("note:read")
  if (!mayRead || missing) return <Navigate to="/dashboard" replace />

  return <Outlet />
}
