import { test, expect, type Page } from '@playwright/test'
import { AxeBuilder } from '@axe-core/playwright'
const pause = async (page: Page, ms = 1600) => {
  if (process.env.RECORD) await page.waitForTimeout(ms)
}
const capture = async (page: Page, name: string) => {
  if (process.env.RECORD)
    await page.screenshot({
      path: 'docs/' + name + '.png',
      fullPage: true,
      style: '#demo-note{visibility:hidden}',
    })
}
const accessible = async (page: Page) => {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true)
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([])
}

const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
const changeFlag = (p: Page, name: string) =>
  p
    .getByRole('navigation')
    .getByRole('button', { name: new RegExp(name) })
    .click()
async function explain(page: Page, n: number, note: string) {
  if (!process.env.RECORD) return
  await page.evaluate(
    ({ n, note }) => {
      document.querySelector('#demo-note')?.remove()
      const aside = document.createElement('div')
      aside.id = 'demo-note'
      aside.style.cssText =
        'position:fixed;left:21px;bottom:209px;width:238px;background:#32294c;color:#faf9ff;padding:20px;border:1px solid #564575;border-radius:12px;line-height:1.55;font-weight:600;font-size:15px'
      const label = document.createElement('div')
      label.style.cssText =
        'font:700 12px var(--mono);color:#cfb6ff;margin-bottom:10px;letter-spacing:1.3px'
      label.textContent = 'DEMO    0' + n + ' / 05'
      aside.append(label, document.createTextNode(note))
      document.querySelector('main')!.append(aside)
    },
    { n, note },
  )
}
test('rollback during a snapshot outage, cold start and recovery', async ({ page }) => {
  await page.goto('/')
  const decision = page.getByTestId('decision'),
    source = page.getByTestId('source')
  const outage = page.getByRole('switch', { name: 'Simulate outage' })
  await expect(source).toHaveText('Fresh')
  await expect(decision).toContainText('Enabled')
  await expect(decision).toContainText('2519')
  await expect(decision).toContainText('3500')
  await accessible(page)
  await capture(page, 'console')
  await explain(page, 1, 'Customer 42 is inside the rollout. Their bucket is below the 35% cutoff.')
  await pause(page, 4000)
  await explain(page, 2, 'The SDK gets HTTP 503. The most recent valid snapshot still works.')
  await outage.click()
  await expect(source).toHaveText('Cached')
  await expect(page.getByText('HTTP 503', { exact: true })).toBeVisible()
  await pause(page, 4200)
  await explain(
    page,
    3,
    'Roll back to 10%. Production is on v4, but this customer still sees v3 while offline.',
  )
  await button(page, 'Roll back to 10%').click()
  await expect(page.getByRole('slider')).toHaveValue('10')
  await expect(decision).toContainText('SDK v3 is behind the published v4.')
  await expect(page.getByTestId('rollout-result')).toContainText('Published v4 · Bucket 2519')
  await expect(page.getByTestId('rollout-result')).toContainText('Disabled')
  await expect(decision).toContainText('Enabled')
  await expect(page.getByText('Restored v2', { exact: true })).toBeVisible()
  await pause(page, 2100)
  if (await button(page, 'Dismiss').isVisible()) await button(page, 'Dismiss').click()
  await capture(page, 'outage')
  await accessible(page)
  await pause(page, 3200)
  await explain(
    page,
    4,
    'Restart the client during the outage. With no cache, the SDK uses the default of false.',
  )
  await button(page, 'Cold start').click()
  await expect(source).toHaveText('Default')
  await expect(decision).toContainText('Disabled')
  await expect(decision).toContainText('defaultValue = false')
  await capture(page, 'cold-start')
  await pause(page, 4400)
  await explain(
    page,
    5,
    'Reconnect. The SDK reads v4 and compares the same bucket against the new cutoff of 1,000.',
  )
  await outage.click()
  await expect(source).toHaveText('Fresh')
  await expect(decision).toContainText('v4 · 10%')
  await expect(decision).toContainText('2519')
  await expect(decision).toContainText('1000')
  await expect(decision).toContainText('Disabled')
  await capture(page, 'restored')
  await pause(page, 4900)
})

test('role restrictions, environment isolation and creating a staging flag', async ({ page }) => {
  await page.goto('/')
  const role = page.getByLabel('Demo identity')
  const env = page.getByLabel('Environment')
  await role.selectOption('teo')
  await expect(page.getByRole('slider')).toBeDisabled()
  await expect(button(page, 'New flag')).toHaveCount(0)
  await env.selectOption('staging')
  await expect(page.getByRole('slider')).toBeEnabled()
  await expect(page.getByRole('slider')).toHaveValue('100')
  await button(page, 'New flag').click()
  await page.getByLabel('Display name').fill('Faster returns')
  await page.getByLabel(/^Key/).fill('faster-returns')
  await page.getByLabel('Description').fill('Offer a drop-off QR code')
  await accessible(page)
  await button(page, 'Create flag').click()
  await expect(page.getByRole('heading', { name: 'Faster returns' })).toBeVisible()
  await expect(page.getByRole('slider')).toHaveValue('0')
  await expect(page.getByTestId('decision')).toContainText('v1 · 0%')
  await env.selectOption('production')
  await expect(page.getByRole('heading', { name: 'Express checkout' })).toBeVisible()
  await page.getByLabel('Find a flag').fill('returns')
  await expect(page.getByText('No matching flags')).toBeVisible()
  await role.selectOption('noa')
  await expect(page.getByRole('slider')).toBeDisabled()
  await env.selectOption('staging')
  await expect(role).toHaveValue('noa')
  await expect(page.getByRole('slider')).toBeDisabled()
  await expect(page.getByText('Read-only in this environment')).toBeVisible()
  await accessible(page)
})

test('a concurrent publish pauses an open review instead of replacing it', async ({
  page,
  context,
}) => {
  const other = await context.newPage()
  await Promise.all([page.goto('/'), other.goto('/')])
  for (const tab of [page, other]) {
    await changeFlag(tab, 'Smart search')
    await expect(tab.getByRole('slider')).toHaveValue('75')
    await button(tab, tab === page ? '50%' : '25%').click()
    await button(tab, 'Review change').click()
    await tab
      .getByLabel('Reason for change')
      .fill(tab === page ? 'Test smaller cohort' : 'Update from another tab')
  }
  await accessible(page)
  await capture(page, 'review')
  await button(other, 'Publish rollout').click()
  await expect(other.getByText('Update from another tab', { exact: true })).toBeVisible()
  await expect(page.getByText(/published rollout changed/i)).toBeVisible({ timeout: 12000 })
  await expect(button(page, 'Publish rollout')).toBeDisabled()
  await page.keyboard.press('Escape')
  await button(page, 'Discard preview').click()
  await expect(page.getByRole('slider')).toHaveValue('25')
  await expect(page.getByText('Update from another tab', { exact: true })).toBeVisible()
  await expect(page.getByText('Test smaller cohort', { exact: true })).toHaveCount(0)
  await other.close()
})

test('mobile keyboard changes the rollout, then restores a specific historical version', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByTestId('source')).toHaveText('Fresh')
  await accessible(page)
  await capture(page, 'mobile')
  await button(page, 'Open navigation').click()
  await accessible(page)
  await changeFlag(page, 'Stock alerts')
  const slider = page.getByRole('slider')
  await expect(slider).toHaveValue('15')
  await slider.focus()
  await slider.press('ArrowRight')
  await expect(slider).toHaveValue('16')
  await button(page, 'Review change').click()
  await page.getByLabel('Reason for change').fill('Add one percent')
  await button(page, 'Publish rollout').click()
  await expect(page.getByText('Add one percent', { exact: true })).toBeVisible()
  await button(page, 'Restore v1 at 0%').click()
  await expect(slider).toHaveValue('0')
  await expect(page.getByTestId('decision')).toContainText('v4 · 0%')
  await page.setViewportSize({ width: 320, height: 700 })
  await accessible(page)
})

test('a dropped snapshot connection expires the cache, then recovers without changing user buckets', async ({
  page,
}) => {
  await page.clock.install()
  await page.goto('/')
  const source = page.getByTestId('source'),
    decision = page.getByTestId('decision')
  await expect(source).toHaveText('Fresh')
  await changeFlag(page, 'Saved baskets')
  await expect(decision).toContainText('Enabled')
  const bucket = await decision.locator('.formula b').first().innerText()
  await page.route('**/sdk/production', (route) => route.abort('connectionfailed'))
  await page.clock.fastForward(5500)
  await expect(source).toHaveText('Cached')
  await expect(page.getByText('No response')).toBeVisible()
  await expect(decision).toContainText('Enabled')
  await page.clock.fastForward(60_000)
  await expect(source).toHaveText('Default')
  await expect(decision).toContainText('expired')
  await expect(decision).toContainText('Disabled')
  await page.unroute('**/sdk/production')
  await page.clock.fastForward(5500)
  await expect(source).toHaveText('Fresh')
  await expect(decision).toContainText('Enabled')
  await expect(decision.locator('.formula b').first()).toHaveText(bucket)
})

test('the inspector separates an incomplete 200 from a transport failure', async ({ page }) => {
  await page.clock.install()
  await page.goto('/')
  const source = page.getByTestId('source')
  const decision = page.getByTestId('decision')
  const partial = page.getByRole('switch', { name: 'Simulate partial snapshot' })
  await expect(source).toHaveText('Fresh')
  const rule = await decision.locator('.result code').innerText()
  const response = page.waitForResponse((r) => r.request().headers()['x-demo-partial'] === '1')
  await partial.focus()
  await page.keyboard.press('Space')
  const broken = await response
  expect(broken.status()).toBe(200)
  expect((await broken.json()).flags['express-checkout']).toBeUndefined()
  await expect(source).toHaveText('Cached')
  await expect(page.getByText('HTTP 200 · Rejected')).toBeVisible()
  await expect(decision).toContainText(rule)
  await expect(decision).toContainText('Rejected inconsistent rules.')
  await expect(page.getByRole('switch', { name: 'Simulate outage' })).toBeDisabled()
  await accessible(page)
  await page.clock.fastForward(60_000)
  await expect(source).toHaveText('Default')
  await expect(decision).toContainText('expired')
  await button(page, 'Cold start').click()
  await expect(decision).toContainText('No snapshot available.')
  await expect(page.getByText('HTTP 200 · Rejected')).toBeVisible()
  await page.setViewportSize({ width: 320, height: 740 })
  await accessible(page)
  await partial.click()
  await expect(source).toHaveText('Fresh')
  await expect(decision).toContainText(rule)
  await expect(page.getByText('HTTP 200', { exact: true })).toBeVisible()
})

test('successful headers with a stalled body time out, expire and recover', async ({ page }) => {
  await page.clock.install()
  await page.goto('/')
  const source = page.getByTestId('source')
  const decision = page.getByTestId('decision')
  const fault = page.getByRole('switch', { name: 'Simulate stalled response' })
  await expect(source).toHaveText('Fresh')
  const rule = await decision.locator('.result code').innerText()
  const headers = page.waitForResponse((r) => r.request().headers()['x-demo-stall'] === '1')
  await fault.focus()
  await page.keyboard.press('Space')
  expect((await headers).status()).toBe(200)
  await page.clock.fastForward(2200)
  await expect(source).toHaveText('Cached')
  await expect(page.getByText('Timed out after 2s')).toBeVisible()
  await expect(page.getByRole('timer')).toContainText('Cache expires in')
  await expect(page.getByRole('switch', { name: 'Simulate outage' })).toBeDisabled()
  await expect(decision).toContainText(rule)
  await accessible(page)
  const left = page.getByRole('progressbar', { name: 'Remaining cache lifetime' })
  const remaining = Number(await left.getAttribute('value'))
  expect(remaining).toBeGreaterThan(0)
  await page.clock.fastForward(4000)
  await expect.poll(async () => Number(await left.getAttribute('value'))).toBeLessThan(remaining)
  await page.clock.fastForward(60_000)
  await expect(source).toHaveText('Default')
  await expect(decision).toContainText('expired')
  await expect(left).toHaveCount(0)
  await page.setViewportSize({ width: 320, height: 740 })
  await accessible(page)
  await fault.press('Space')
  await page.clock.fastForward(2200)
  await expect(source).toHaveText('Fresh')
  await expect(decision).toContainText(rule)
  await expect(page.getByText('HTTP 200', { exact: true })).toBeVisible()
})
