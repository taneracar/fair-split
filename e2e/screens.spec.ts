import { test } from '@playwright/test'

// Only for looking at the pages: SCREENS=1 npx playwright test screens
test.skip(!process.env['SCREENS'], 'set SCREENS=1')

for (const [name, path] of [['list', '/'], ['shipping', '/experiments/free-shipping-50'], ['button', '/experiments/buy-button-wording'], ['split', '/experiments/sticky-cart-bar'], ['shop', '/shop'], ['peeking', '/peeking']] as const) {
  test(name, async ({ page }, { project }) => {
    await page.goto(path)
    if (name === 'peeking') {
      await page.getByRole('button', { name: 'Run the simulation' }).click()
      await page.getByText(/Share of experiments that announced/).waitFor()
    }
    await page.waitForLoadState('networkidle')
    await page.screenshot({ path: `test-results/screens/${project.name}-${name}.png`, fullPage: true })
    if (name === 'shipping' && project.name === 'desktop') {
      await page.setViewportSize({ width: 860, height: 1250 })
      await page.screenshot({ path: 'docs/results.png' })
    }
  })
}
