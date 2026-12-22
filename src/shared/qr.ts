import { renderSVG } from 'uqr'

export function renderCardQrSvg(url: string, options?: { border?: number; pixelSize?: number }): string {
  return renderSVG(url, {
    ecc: 'M',
    border: options?.border ?? 3,
    pixelSize: options?.pixelSize ?? 12,
    whiteColor: '#FFFFFF',
    blackColor: '#111315',
  })
}
