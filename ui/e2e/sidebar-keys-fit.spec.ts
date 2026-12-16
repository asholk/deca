/** The folded footer stays inside the sidebar at each supported width. */
import path from 'node:path'
import { expect, test } from './fixtures'

const shotsDir = process.env.CAPROCK_SHOTS_DIR ? path.resolve(process.env.CAPROCK_SHOTS_DIR) : ''
const platforms = ['MacIntel', 'Win32', 'Linux x86_64']

for (const platform of platforms) {
  for (const width of [240, 260, 320]) {
    test(`the folded footer fits ${width}px on ${platform}`, async ({ app, page }) => {
      await page.addInitScript((name) => {
        Object.defineProperty(navigator, 'platform', { get: () => name })
        localStorage.setItem('caprock.app.project-folds', JSON.stringify(['footer']))
      }, platform)
      await app.open()
      await page.evaluate((w) => document.documentElement.style.setProperty('--app-sidebar-w', `${w}px`), width)
      const footer = page.locator('[data-sidebar-footer]')
      await expect(footer.locator('[data-footer-action] button').first()).toBeVisible()
      await expect(footer.locator('kbd')).toHaveCount(0)
      await expect(footer.getByRole('button', { name: /^Dashboard/ })).toHaveAttribute('title', platform === 'MacIntel' ? /⌘D/ : /Alt\+D/)

      const fits = await footer.evaluate((band) => {
        const { left, right } = band.getBoundingClientRect()
        return [...band.querySelectorAll('button')].every((button) => {
          const box = button.getBoundingClientRect()
          return box.left >= left - 0.5 && box.right <= right + 0.5
        })
      })
      expect(fits).toBe(true)
      if (shotsDir) await footer.screenshot({ path: path.join(shotsDir, `sidebar-actions-${platform}-${width}.png`) })
    })
  }
}
