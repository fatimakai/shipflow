import { Eye } from "lucide-react"
import { useNavigate } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { useAuthStore } from "@/stores/auth.store"

import { signOut } from "../auth-session"

export function GuestBanner() {
  const navigate = useNavigate()
  const isGuest = useAuthStore((state) => state.user?.isGuest === true)

  if (!isGuest) {
    return null
  }

  return (
    <div
      className="border-b border-primary/20 bg-primary/10 px-4 py-2.5 lg:px-6"
      role="status"
    >
      <div className="mx-auto flex max-w-screen-2xl flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2 text-sm text-foreground">
          <Eye className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <span>
            Read-only demo. Sign in with Google or GitHub for full access.
          </span>
        </div>
        <Button
          className="self-end sm:self-auto"
          onClick={() =>
            void signOut()
              .catch(() => undefined)
              .then(() => navigate("/login", { replace: true }))
          }
          size="sm"
          type="button"
          variant="outline"
        >
          Sign in
        </Button>
      </div>
    </div>
  )
}
