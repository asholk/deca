import { describe, expect, it } from 'vitest'
import { parseDuatTokens } from './duatTheme'

const stylesheet = `
  :root {
    --glass-size: 28px;
    --glass-radius: 14px;
    --glass-control-radius: 6px;
    --glass-inline: 14px;
    --glass-block: 8px;
    --glass-gap: 6px;
    --glass-row-gap: 2px;
    --glass-font-size: 12.5px;
    --glass-line: 14px;
    --glass-icon: 16px;
    --glass-disclosure: 16px;
    --glass-light-fill: rgb(255 255 255 / 10%);
    --glass-chevron: url("data:image/svg+xml,%3Csvg%3E");
    --glass-accent: #38bdff;
    --glass-edge: rgb(255 255 255 / 20%);
    --glass-muted: #d2d9e8;
    --scene-page-base: #222222;
  }
  .sample { --glass-accent: #123456; }
`

describe('Duat source tokens', () => {
  it('reads the shared root colors and geometry', () => {
    expect(parseDuatTokens(stylesheet)).toEqual({
      accent: '#38bdff', muted: '#d2d9e8', canvas: '#222222',
      radius: '14px', controlRadius: '6px', size: '28px', edge: 'rgb(255 255 255 / 20%)',
      inline: '14px', block: '8px', gap: '6px', rowGap: '2px', fontSize: '12.5px',
      line: '14px', icon: '16px', disclosure: '16px', lightFill: 'rgb(255 255 255 / 10%)',
    })
  })

  it('rejects incomplete or nonliteral updates', () => {
    expect(() => parseDuatTokens(stylesheet.replace('--glass-accent:', '--other:'))).toThrow()
    expect(() => parseDuatTokens(stylesheet.replace('#38bdff', 'url(theme.png)'))).toThrow()
    expect(() => parseDuatTokens(stylesheet.replace('12.5px', 'inherit'))).toThrow()
    expect(parseDuatTokens(stylesheet.replace('--glass-font-size: 12.5px;', '')).fontSize).toBeUndefined()
  })
})
