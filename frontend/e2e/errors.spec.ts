import { expect, test, type Page } from "@playwright/test"

// Each test makes a lazy-loaded page fail to download, as can happen to a tab
// left open across a deploy.

const owner = {
  avatarUrl: null,
  displayName: "Browser User",
  email: "browser@example.com",
  emailVerified: true,
  id: "69847052-dcab-4ca5-aec4-2be917302cca",
}

async function mockSignIn(page: Page) {
  const json = (body: unknown, status = 200) => ({
    body: JSON.stringify(body),
    contentType: "application/json",
    status,
  })

  await page.route("**/api/v1/**", (route) => route.fulfill(json({}, 404)))
  await page.route("**/api/v1/auth/refresh", (route) =>
    route.fulfill(json({ message: "A refresh token is required" }, 401))
  )
  await page.route("**/api/v1/auth/login", (route) =>
    route.fulfill(
      json({
        accessToken: "browser-access-token",
        expiresIn: 900,
        tokenType: "Bearer",
        user: owner,
      })
    )
  )
  await page.route("**/api/v1/organizations?**", (route) =>
    route.fulfill(
      json({
        items: [
          {
            createdAt: "2026-08-01T00:00:00.000Z",
            currentUserCapabilities: ["organization:read", "billing:read"],
            currentUserRole: "OWNER",
            id: "11111111-1111-4111-8111-111111111111",
            memberCount: 1,
            membershipId: "22222222-2222-4222-8222-222222222222",
            name: "Northstar Labs",
            owner,
            ownerId: owner.id,
            slug: "northstar-labs",
            updatedAt: "2026-08-01T00:00:00.000Z",
          },
        ],
        pagination: { limit: 100, page: 1, total: 1, totalPages: 1 },
      })
    )
  )
}

test("shows a full-page error screen outside the signed-in layout", async ({
  page,
}) => {
  await mockSignIn(page)
  await page.route("**/features/auth/pages/LoginPage.tsx*", (route) =>
    route.abort()
  )

  await page.goto("/login")

  await expect(
    page.getByRole("heading", { name: "Something went wrong" })
  ).toBeVisible()
  await expect(page.getByRole("button", { name: "Reload page" })).toBeVisible()
})

test("keeps the sidebar when a signed-in page breaks", async ({ page }) => {
  await mockSignIn(page)
  await page.route("**/pages/settings/Billing.tsx*", (route) => route.abort())

  await page.goto("/login")
  await page.getByLabel("Email address").fill(owner.email)
  await page
    .getByLabel("Password", { exact: true })
    .fill("correct horse battery staple")
  await page.getByRole("button", { name: "Sign in" }).click()
  await page.getByRole("link", { name: "Billing" }).click()

  await expect(
    page.getByRole("heading", { name: "Something went wrong" })
  ).toBeVisible()

  await page.getByRole("link", { name: "Dashboard" }).click()

  await expect(
    page.getByRole("heading", { name: "Northstar Labs" })
  ).toBeVisible()
  await expect(
    page.getByRole("heading", { name: "Something went wrong" })
  ).toHaveCount(0)
})
