import {
  expect,
  request as playwrightRequest,
  test,
  type APIRequestContext,
  type APIResponse,
  type Locator,
  type Page,
} from "@playwright/test";

import {
  advanceNextDueOn,
  formatShortCalendarDate,
} from "../lib/calendar-date";

import {
  addMemberReadOnly,
  authenticatePage,
  closeDb,
  cookieHeader,
  createVerifiedUser,
  runSuffix,
  signIn,
} from "./helpers";

/**
 * Done and Undo on Upcoming, Monthlies, and Daily, plus Upcoming jump links.
 * Setup goes through the API. The behavior under test goes through the browser.
 * The Personal Space is UTC, so this file's browser is UTC too.
 */

let ownerApi: APIRequestContext;
let ownerSession: string;
let personalSpaceId: string;
let dailySectionId: string;

test.use({ timezoneId: "UTC" });

test.beforeAll(async ({ request }) => {
  const owner = await createVerifiedUser(request, "E2E Undo Owner");
  ownerSession = await signIn(request, owner);
  ownerApi = await playwrightRequest.newContext({
    extraHTTPHeaders: { cookie: cookieHeader(ownerSession) },
  });

  await request.get("/spaces", {
    headers: { cookie: cookieHeader(ownerSession) },
  });

  const spaces = await ownerApi.get("/api/v1/spaces");
  expect(spaces.status()).toBe(200);
  const list = (await spaces.json()) as Array<{ id: string; name: string }>;
  const personal = list.find((space) => space.name === "Personal");
  if (!personal) throw new Error("Personal Space was not created");
  personalSpaceId = personal.id;

  const sectionsResponse = await ownerApi.get(
    `/api/v1/spaces/${personalSpaceId}/sections`,
  );
  expect(sectionsResponse.status()).toBe(200);
  const sections = (await sectionsResponse.json()) as Array<{
    id: string;
    kind: string;
  }>;
  const daily = sections.find((row) => row.kind === "daily");
  if (!daily) throw new Error("Personal Space has no Daily section");
  dailySectionId = daily.id;
});

test.afterAll(async () => {
  await ownerApi.dispose();
  await closeDb();
});

/** UTC calendar day, offset from today. Matches the Personal Space zone. */
function isoDaysFromToday(days: number): string {
  const now = new Date();
  const date = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days),
  );
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

async function readCreated<T>(response: APIResponse): Promise<T> {
  if (response.status() !== 201) {
    throw new Error(
      `Create failed: ${response.status()} ${await response.text()}`,
    );
  }
  return response.json() as Promise<T>;
}

async function seedTask(title: string, dueOn?: string): Promise<void> {
  await readCreated(
    await ownerApi.post(`/api/v1/spaces/${personalSpaceId}/tasks`, {
      data: {
        sectionId: dailySectionId,
        title,
        ...(dueOn ? { dueOn } : {}),
      },
    }),
  );
}

async function seedMonthly(
  title: string,
  dueDayOfMonth: number,
): Promise<string> {
  const created = await readCreated<{ nextDueOn: string }>(
    await ownerApi.post(`/api/v1/spaces/${personalSpaceId}/monthlies`, {
      data: { title, dueDayOfMonth },
    }),
  );
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(created.nextDueOn);
  if (!match) {
    throw new Error(`Monthly nextDueOn was not a calendar day: ${created.nextDueOn}`);
  }
  return match[1];
}

function undoToast(page: Page): Locator {
  return page.getByRole("status").filter({ hasText: "Undo window" });
}

/**
 * The row that owns a Done control. Upcoming and Monthlies keep the date in
 * a span next to that control; the nearest ancestor div that contains a span
 * is the row, so the panel around it is not included.
 */
function rowForDone(page: Page, doneName: string): Locator {
  return page
    .getByRole("button", { name: doneName, exact: true })
    .locator("xpath=ancestor::div[.//span][1]");
}

async function openSpace(
  page: Page,
  slug: "upcoming" | "daily" | "monthlies",
): Promise<void> {
  await authenticatePage(page, ownerSession);
  await page.goto(`/spaces/${personalSpaceId}/${slug}`);
  const heading =
    slug === "upcoming" ? "Upcoming" : slug === "daily" ? "Daily" : "Monthlies";
  await expect(
    page.getByRole("heading", { name: heading, exact: true }),
  ).toBeVisible();
}

/**
 * Clicks Undo once the post-complete UI is on screen. Callers wait for that
 * UI first so a refresh of the complete cannot land after the restore.
 */
async function clickUndo(page: Page): Promise<void> {
  const toast = undoToast(page);
  await expect(toast).toBeVisible();
  await toast.getByRole("button", { name: "Undo", exact: true }).click();
}

test.describe("Upcoming undo", () => {
  test("Upcoming Task Done leaves the list and Undo brings it back", async ({
    page,
  }) => {
    const title = `E2E undo task ${runSuffix()}`;
    const dueOn = isoDaysFromToday(12);
    await seedTask(title, dueOn);

    await openSpace(page, "upcoming");

    const doneName = `Mark ${title} done`;
    const toast = undoToast(page);
    await page.getByRole("button", { name: doneName, exact: true }).click();

    await expect(toast).toBeVisible();
    await expect(toast).toContainText("Undo window");
    await expect(toast).toContainText(title);
    await expect(toast).toContainText("Reopen from this window");
    await expect(toast.getByRole("button", { name: "Undo", exact: true })).toBeVisible();
    await expect(
      toast.getByRole("button", { name: "Dismiss", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: doneName, exact: true }),
    ).toHaveCount(0);

    await clickUndo(page);
    await expect(undoToast(page)).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: doneName, exact: true }),
    ).toBeVisible();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await expect(
      rowForDone(page, doneName).getByText(formatShortCalendarDate(dueOn), {
        exact: true,
      }),
    ).toBeVisible();
  });

  test("Upcoming Monthly Done advances the short date and Undo restores it", async ({
    page,
  }) => {
    const title = `E2E undo monthly ${runSuffix()}`;
    const dueDayOfMonth = 15;
    const nextDueOn = await seedMonthly(title, dueDayOfMonth);
    const priorShort = formatShortCalendarDate(nextDueOn);
    const nextShort = formatShortCalendarDate(
      advanceNextDueOn(nextDueOn, dueDayOfMonth),
    );

    await openSpace(page, "upcoming");

    const doneName = `Mark ${title} done for this period`;
    const row = rowForDone(page, doneName);
    await expect(row.getByText(priorShort, { exact: true })).toBeVisible();

    await row.getByRole("button", { name: doneName, exact: true }).click();

    const toast = undoToast(page);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText(`Undo restores ${priorShort}`);
    await expect(row.getByText(nextShort, { exact: true })).toBeVisible();
    await expect(row.getByText(priorShort, { exact: true })).toHaveCount(0);

    await clickUndo(page);
    await expect(undoToast(page)).toHaveCount(0);
    await expect(
      rowForDone(page, doneName).getByText(priorShort, { exact: true }),
    ).toBeVisible();
  });

  test("Upcoming kind lines jump to Daily and Monthlies", async ({ page }) => {
    const taskTitle = `E2E jump task ${runSuffix()}`;
    const monthlyTitle = `E2E jump monthly ${runSuffix()}`;
    await seedTask(taskTitle, isoDaysFromToday(18));
    await seedMonthly(monthlyTitle, 22);

    await openSpace(page, "upcoming");

    const taskLink = rowForDone(page, `Mark ${taskTitle} done`).getByRole(
      "link",
      { name: "Task · Daily", exact: true },
    );
    await expect(taskLink).toHaveAttribute(
      "href",
      `/spaces/${personalSpaceId}/daily`,
    );
    await taskLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/spaces/${personalSpaceId}/daily$`),
    );
    await expect(
      page.getByRole("heading", { name: "Daily", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(taskTitle, { exact: true })).toBeVisible();

    await openSpace(page, "upcoming");

    const monthlyLink = rowForDone(
      page,
      `Mark ${monthlyTitle} done for this period`,
    ).getByRole("link", { name: "Monthly", exact: true });
    await expect(monthlyLink).toHaveAttribute(
      "href",
      `/spaces/${personalSpaceId}/monthlies`,
    );
    await monthlyLink.click();
    await expect(page).toHaveURL(
      new RegExp(`/spaces/${personalSpaceId}/monthlies$`),
    );
    await expect(
      page.getByRole("heading", { name: "Monthlies", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(monthlyTitle, { exact: true })).toBeVisible();
  });

  test("Monthlies Done shows the undo toast and Undo restores the due label", async ({
    page,
  }) => {
    const title = `E2E monthlies toast ${runSuffix()}`;
    const dueDayOfMonth = 8;
    const nextDueOn = await seedMonthly(title, dueDayOfMonth);
    const priorLabel = `due ${formatShortCalendarDate(nextDueOn)}`;
    const nextLabel = `due ${formatShortCalendarDate(
      advanceNextDueOn(nextDueOn, dueDayOfMonth),
    )}`;

    await openSpace(page, "monthlies");

    const doneName = `Mark ${title} done for this period`;
    const done = page.getByRole("button", { name: doneName, exact: true });
    const dueLabel = rowForDone(page, doneName).getByText(/^due /);
    await expect(dueLabel).toHaveText(priorLabel);

    // Monthlies paints the next due date as soon as Done returns, before the
    // refresh in that same response has committed. Undo only after the save
    // finishes and the button is enabled again, so that refresh cannot land
    // on top of the restore.
    const completed = page.waitForResponse((response) => {
      const request = response.request();
      return (
        request.method() === "POST" &&
        request.headers()["next-action"] !== undefined
      );
    });
    await done.click();
    await (await completed).finished();

    const toast = undoToast(page);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText(title);
    await expect(toast).toContainText(
      `Undo restores ${formatShortCalendarDate(nextDueOn)}`,
    );
    await expect(dueLabel).toHaveText(nextLabel);
    await expect(done).toBeEnabled();

    await clickUndo(page);
    await expect(undoToast(page)).toHaveCount(0);
    await expect(dueLabel).toHaveText(priorLabel);
  });

  test("Daily checkbox complete shows the undo toast and Undo reopens the Task", async ({
    page,
  }) => {
    const title = `E2E daily undo ${runSuffix()}`;
    await seedTask(title);

    await openSpace(page, "daily");

    await page.getByRole("checkbox", { name: `Complete ${title}` }).click();

    const toast = undoToast(page);
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("Undo window");
    await expect(toast).toContainText(title);
    await expect(toast).toContainText("Reopen from this window");
    await expect(
      page.getByRole("checkbox", { name: `Reopen ${title}` }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("checkbox", { name: `Complete ${title}` }),
    ).toHaveCount(0);

    await clickUndo(page);
    await expect(undoToast(page)).toHaveCount(0);

    const checkbox = page.getByRole("checkbox", { name: `Complete ${title}` });
    await expect(checkbox).toBeVisible();
    await expect(checkbox).toHaveAttribute("aria-checked", "false");
    await expect(page.getByText(title, { exact: true })).not.toHaveClass(
      /line-through/,
    );
  });

  test("read-only Viewer sees Upcoming titles and no Done control", async ({
    page,
    request,
  }) => {
    const taskTitle = `E2E viewer task ${runSuffix()}`;
    const monthlyTitle = `E2E viewer monthly ${runSuffix()}`;
    await seedTask(taskTitle, isoDaysFromToday(6));
    await seedMonthly(monthlyTitle, 11);

    const member = await createVerifiedUser(request, "E2E Undo Viewer");
    const memberSession = await signIn(request, member);
    await addMemberReadOnly(
      request,
      ownerSession,
      personalSpaceId,
      member,
      memberSession,
    );

    await authenticatePage(page, memberSession);
    await page.goto(`/spaces/${personalSpaceId}/upcoming`);
    await expect(
      page.getByRole("heading", { name: "Upcoming", exact: true }),
    ).toBeVisible();
    await expect(page.getByText("Read-only", { exact: true })).toBeVisible();
    await expect(page.getByText(taskTitle, { exact: true })).toBeVisible();
    await expect(page.getByText(monthlyTitle, { exact: true })).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Mark .+ done/ }),
    ).toHaveCount(0);
    await expect(undoToast(page)).toHaveCount(0);
  });

  test("Upcoming has no compose field", async ({ page }) => {
    const title = `E2E upcoming compose ${runSuffix()}`;
    await seedTask(title, isoDaysFromToday(9));

    await openSpace(page, "upcoming");
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await expect(page.getByLabel("Add to Daily")).toHaveCount(0);
    await expect(page.getByLabel("Add to Monthlies")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Add", exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: /Actions for / })).toHaveCount(
      0,
    );
  });
});
