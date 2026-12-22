import { useQuery } from "@tanstack/react-query"

import { env } from "@/config/env"

import { guestApi } from "./guest-api"

/**
 * Whether to offer "View as guest". The backend answers 404 when the feature is
 * off, so one environment variable there switches the button off everywhere.
 * Any error means "not available".
 */
export function useGuestAvailability(): boolean {
  const query = useQuery({
    enabled: env.isPublicDemo,
    queryFn: guestApi.availability,
    queryKey: ["guest", "availability"],
    refetchOnWindowFocus: false,
    retry: false,
    staleTime: 60_000,
  })

  return env.isPublicDemo && query.data?.enabled === true
}
