import { zodResolver } from "@hookform/resolvers/zod"
import { useMutation } from "@tanstack/react-query"
import { Eye, LoaderCircle } from "lucide-react"
import { useForm } from "react-hook-form"
import { Link, useLocation, useNavigate } from "react-router-dom"

import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { env } from "@/config/env"
import { useAuthStore } from "@/stores/auth.store"

import { authApi, isTwoFactorChallenge } from "../auth-api"
import { getAuthErrorMessage } from "../auth-errors"
import { consumeAuthReturnPath } from "../auth-return-path"
import { loginSchema, type LoginValues } from "../auth-schemas"
import { applyAuthentication, startGuestSession } from "../auth-session"
import { AuthFormError } from "../components/AuthFormError"
import { AuthLayout } from "../components/AuthLayout"
import { OAuthButtons } from "../components/OAuthButtons"
import { PasswordInput } from "../components/PasswordInput"
import { useGuestAvailability } from "../use-guest-availability"

interface LoginLocationState {
  from?: { hash?: string; pathname?: string; search?: string }
  notice?: string
}

export function LoginPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const state = location.state as LoginLocationState | null
  const form = useForm<LoginValues>({
    defaultValues: { email: "", password: "" },
    resolver: zodResolver(loginSchema),
  })
  const login = useMutation({
    mutationFn: authApi.login,
    onSuccess: (authentication) => {
      if (isTwoFactorChallenge(authentication)) {
        navigate("/auth/two-factor", {
          state: {
            challengeToken: authentication.challengeToken,
            from: state?.from,
          },
        })
        return
      }

      applyAuthentication(authentication)
      const returnPath = consumeAuthReturnPath(state?.from)
      navigate(returnPath, { replace: true })
    },
  })

  const guestAvailable = useGuestAvailability()
  const guestSessionEnded = useAuthStore((store) => store.guestSessionEnded)
  const startGuest = useMutation({
    mutationFn: startGuestSession,
    onSuccess: () => {
      navigate(consumeAuthReturnPath(state?.from), { replace: true })
    },
  })

  return (
    <AuthLayout
      title="Welcome back"
      description="Sign in to continue to your ShipFlow workspace."
      footer={
        env.isPublicDemo ? (
          <>New to ShipFlow? Continue with Google or GitHub above.</>
        ) : (
          <>
            New to ShipFlow?{" "}
            <Link
              className="font-medium text-primary hover:underline"
              to="/register"
            >
              Create an account
            </Link>
          </>
        )
      }
    >
      <div className="space-y-5">
        {state?.notice && (
          <div
            className="rounded-md border border-success/20 bg-success/10 px-3 py-2.5 text-sm text-success"
            role="status"
          >
            {state.notice}
          </div>
        )}

        {guestSessionEnded && (
          <div
            className="flex flex-col gap-2 rounded-md border border-border bg-secondary px-3 py-2.5 text-sm text-foreground sm:flex-row sm:items-center sm:justify-between"
            role="status"
          >
            <span>Your guest session has ended.</span>
            {guestAvailable && (
              <Button
                disabled={startGuest.isPending}
                onClick={() => startGuest.mutate()}
                size="sm"
                type="button"
                variant="outline"
              >
                Start again
              </Button>
            )}
          </div>
        )}

        <OAuthButtons />

        <form
          className="space-y-4"
          onSubmit={form.handleSubmit((values) => login.mutate(values))}
          noValidate
        >
          <div className="space-y-2">
            <Label htmlFor="email">Email address</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              aria-invalid={Boolean(form.formState.errors.email)}
              {...form.register("email")}
            />
            {form.formState.errors.email && (
              <p className="text-xs text-danger">
                {form.formState.errors.email.message}
              </p>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor="password">Password</Label>
              {env.isPublicDemo ? (
                <span className="text-xs text-muted-foreground">
                  Recovery unavailable in demo
                </span>
              ) : (
                <Link
                  className="text-xs font-medium text-primary hover:underline"
                  to="/forgot-password"
                >
                  Forgot password?
                </Link>
              )}
            </div>
            <PasswordInput
              id="password"
              autoComplete="current-password"
              aria-invalid={Boolean(form.formState.errors.password)}
              {...form.register("password")}
            />
            {form.formState.errors.password && (
              <p className="text-xs text-danger">
                {form.formState.errors.password.message}
              </p>
            )}
          </div>

          <AuthFormError
            message={login.isError ? getAuthErrorMessage(login.error) : null}
          />

          <Button
            className="h-9 w-full"
            type="submit"
            disabled={login.isPending}
          >
            {login.isPending && <LoaderCircle className="animate-spin" />}
            Sign in
          </Button>
        </form>

        {guestAvailable && (
          <div className="space-y-3 border-t border-border pt-5">
            <p className="text-xs text-muted-foreground">
              Just looking? Browse the demo workspace without signing in. It is
              read-only and the session ends after a short while.
            </p>
            <AuthFormError
              message={
                startGuest.isError
                  ? getAuthErrorMessage(startGuest.error)
                  : null
              }
            />
            <Button
              className="h-9 w-full"
              disabled={startGuest.isPending}
              onClick={() => startGuest.mutate()}
              type="button"
              variant="outline"
            >
              {startGuest.isPending ? (
                <LoaderCircle className="animate-spin" />
              ) : (
                <Eye />
              )}
              View as guest
            </Button>
          </div>
        )}
      </div>
    </AuthLayout>
  )
}
