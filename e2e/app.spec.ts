import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function checkPage(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`)).toEqual([])
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('the list gives a verdict for each experiment and leads to the details', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('link', { name: /Video on the product page.*Ship it/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Wording of the buy button.*No difference worth having/ })).toBeVisible()
  await expect(page.getByRole('link', { name: /Cart bar that stays on screen.*Do not read the results/ })).toBeVisible()
  await checkPage(page)
  await page.getByRole('link', { name: /Free shipping from \$50.*Do not ship/ }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Free shipping from $50' })).toBeVisible()
  await expect(page.getByText('Margin per visitor ($) got worse, whatever the main metric says.')).toBeVisible()
  await checkPage(page)
  await page.goBack()
  await expect(page.getByRole('heading', { level: 1, name: 'Experiments' })).toBeVisible()
})

test('the chart can be read with the keyboard and as a table', async ({ page }) => {
  await page.goto('/experiments/buy-button-wording')
  await expect(page.getByText('Classic test would have called it, too early')).toBeVisible()
  const chart = page.getByRole('img', { name: /difference by day/ })
  await chart.focus()
  await page.keyboard.press('ArrowLeft')
  const last = await page.locator('.tip .muted').textContent()
  await page.keyboard.press('ArrowLeft')
  await expect(page.locator('.tip .muted')).not.toHaveText(last!)
  await page.getByText('Show the numbers').click()
  await expect(page.getByRole('row', { name: /^5 / })).toBeVisible()
  await checkPage(page)
})

test('a broken split hides the results until asked', async ({ page }) => {
  await page.goto('/experiments/sticky-cart-bar')
  await expect(page.getByText(/something is losing people/)).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Visitors who open the cart' })).toBeHidden()
  await page.getByText('Show the results anyway').click()
  await expect(page.getByRole('heading', { name: 'Visitors who open the cart' })).toBeVisible()
  await checkPage(page)
})

test('an order in the shop reaches the results, a forced arm does not', async ({ page, request }) => {
  const people = async () => {
    const { results } = await (await request.get('/api/experiments/free-shipping-50')).json()
    return { users: results.split.control + results.split.treatment, orders: results.primary.latest.arms.control.sum + results.primary.latest.arms.treatment.sum }
  }
  const before = await people()
  await page.goto('/shop?force=treatment')
  await expect(page.getByText('Free shipping from $50', { exact: true })).toBeVisible()
  await expect(page.getByText(/forced by the address bar/)).toBeVisible()
  await page.goto('/shop?force=control')
  await expect(page.getByText('Free shipping from $75', { exact: true })).toBeVisible()

  await page.goto('/shop')
  await expect(page.getByText(/You are in the (control|treatment) group\./)).toBeVisible()
  await page.getByRole('button', { name: 'Add Canvas tote' }).click()
  await expect(page.getByText(/Cart: \$28/)).toBeVisible()
  await checkPage(page)
  await page.getByRole('button', { name: 'Place order' }).click()
  await expect(page.getByText('Order placed. Thank you!')).toBeVisible()
  // The other browser project shops at the same time, so this checks "at least", and the unit tests check "exactly".
  await expect.poll(async () => { const now = await people(); return now.users > before.users && now.orders > before.orders }).toBe(true)
})

test('the same visitor keeps their group after a reload', async ({ page }) => {
  await page.goto('/shop')
  const banner = page.locator('.banner')
  for (let i = 0; i < 4; i++) {
    const before = await banner.textContent()
    await page.reload()
    await expect(banner).toHaveText(before!)
    await page.getByRole('button', { name: 'Become a new visitor' }).click()
  }
})

test('the shop still works when the flag service is down', async ({ page }) => {
  await page.route('**/api/definitions', (route) => route.abort())
  await page.goto('/shop')
  await expect(page.getByText('Free shipping from $75', { exact: true })).toBeVisible()
  await expect(page.getByText(/not counted \(unavailable\)/)).toBeVisible()
})

test('shipping without evidence needs a reason', async ({ page, request }, { project }) => {
  const key = `gut-feeling-${project.name}-${Date.now()}`
  await request.post('/api/experiments', { data: {
    key, name: 'Gut feeling', hypothesis: 'Just a hunch.', arms: { control: 'Old', treatment: 'New' }, traffic: 20,
    primary: { event: 'signup', label: 'Sign-ups', kind: 'rate', good: 'up', mde: 0.02 },
  } })
  await page.goto(`/experiments/${key}`)
  await page.getByRole('button', { name: 'Start the experiment' }).click()
  await expect(page.getByRole('button', { name: 'Save share' })).toBeDisabled()
  await page.getByRole('slider').fill('10')
  await page.getByRole('button', { name: 'Save share' }).click()
  await expect(page.getByRole('alert')).toContainText('Traffic can only go up')
  await page.getByRole('radio', { name: 'New' }).check()
  await page.getByRole('button', { name: 'Stop the experiment' }).click()
  await expect(page.getByRole('alert')).toContainText('Give a reason')
  await checkPage(page)
  await page.getByLabel(/Why ship it anyway/).fill('The old one is being switched off.')
  await page.getByRole('button', { name: 'Stop the experiment' }).click()
  await expect(page.getByText(/Reason: The old one is being switched off/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Stop the experiment' })).toBeHidden()
})

test('the peeking simulation shows the problem and the price', async ({ page }) => {
  await page.goto('/peeking')
  await page.getByRole('button', { name: 'Run the simulation' }).click()
  await expect(page.getByText(/Share of experiments that announced a winner/)).toBeVisible({ timeout: 30_000 })
  const figures = page.locator('.figures dd')
  expect(parseFloat((await figures.nth(0).textContent())!)).toBeGreaterThan(15)
  expect(parseFloat((await figures.nth(2).textContent())!)).toBeLessThan(5)
  await checkPage(page)
  await page.getByRole('radio', { name: /Better/ }).check()
  await page.getByRole('button', { name: 'Run the simulation' }).click()
  await expect(page.getByText(/that is the price/)).toBeVisible({ timeout: 30_000 })
})
