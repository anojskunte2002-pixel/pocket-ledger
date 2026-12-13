// Renders icons/icon.svg into the PNG sizes iPad and browsers want. Needs Playwright.
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const svg = fs.readFileSync('icons/icon.svg', 'utf8');
  const browser = await chromium.launch();
  for (const size of [180, 192, 512]) {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    await page.setContent(`<style>html,body{margin:0}</style>${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}`);
    await page.screenshot({ path: `icons/icon-${size}.png`, omitBackground: true });
    await page.close();
  }
  await browser.close();
  console.log('icons done');
})();
