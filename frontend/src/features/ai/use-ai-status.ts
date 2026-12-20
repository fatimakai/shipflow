import { useQuery } from "@tanstack/react-query"

import type { OrganizationResponseDto } from "@/api/generated"
import { hasOrganizationCapability } from "@/features/organizations/organization-capabilities"

import { aiApi } from "./ai-api"

/**
 * True only once the backend has said the assistant is enabled for this
 * deployment. It stays false while loading or on any error, so the menu item
 * never flashes in for a feature that is switched off.
 */
export function useAiAvailability(
  organization: OrganizationResponseDto | null
): boolean {
  const organizationId = organization?.id ?? null
  const allowed =
    organization !== null && hasOrganizationCapability(organization, "ai:use")

  const status = useQuery({
    enabled: allowed && organizationId !== null,
    queryKey: ["organization", organizationId, "ai-status"],
    queryFn: () => aiApi.getStatus(organizationId!),
    // The setting only changes with a deployment, so ask rarely and never retry.
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  return allowed && status.data?.enabled === true
}
