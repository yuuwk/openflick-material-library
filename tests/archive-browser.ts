import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import JSZip from 'jszip'
import { chromium, expect } from '@playwright/test'
import { api, base, fixture, sample, session } from './fixture'

fixture(async (_db, startWorker) => {
  const executablePath =
    process.env.CHROME_PATH ||
    ['C:/Program Files/Google/Chrome/Application/chrome.exe'].find((path) => existsSync(path))
  const browser = await chromium.launch({ headless: true, executablePath })
  const page = await browser.newPage()
  await page.context().addCookies([{ url: base, name: 'auth-token', value: 'admin-id', httpOnly: true }])
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  try {
    startWorker()
    await page.goto(base + '/material-library')
    await page.getByRole('button', { name: '创建项目', exact: true }).click()
    await page.getByPlaceholder('例如 民国系列').fill('ZIP 界面')
    await page.getByRole('button', { name: '创建项目', exact: true }).click()
    const root = '/dramas/' + (await session('admin-id')('/dramas')).items[0].id

    const materials = new JSZip()
    materials.file('目录/第一份.txt', '第一份')
    materials.file('第二份.txt', '第二份')
    await page.getByRole('button', { name: '上传物料', exact: true }).last().click()
    await page.locator('input[type=file]').setInputFiles({
      name: '逐项物料.zip',
      mimeType: 'application/zip',
      buffer: await materials.generateAsync({ type: 'nodebuffer' }),
    })
    const first = page.getByRole('button', { name: '配置 目录/第一份.txt', exact: true })
    await expect(first).toBeVisible()
    await first.click()
    const archiveList = page.locator('.archive-list')
    assert.equal(await archiveList.evaluate((element) => getComputedStyle(element).maxHeight), 'none')
    assert.equal(await archiveList.evaluate((element) => getComputedStyle(element).overflow), 'visible')
    const dialog = page.getByRole('dialog')
    await expect
      .poll(() => dialog.evaluate((element) => element.scrollHeight > element.clientHeight))
      .toBe(true)
    const remarkInput = page.getByLabel('备注', { exact: true })
    await remarkInput.scrollIntoViewIfNeeded()
    const remarkBox = await remarkInput.boundingBox()
    const dialogBox = await dialog.boundingBox()
    assert.ok(remarkBox && dialogBox)
    assert.ok(remarkBox.y >= dialogBox.y && remarkBox.y + remarkBox.height <= dialogBox.y + dialogBox.height)
    await page.getByLabel('物料名称', { exact: true }).fill('人工名称一')
    await page.getByLabel('标签', { exact: true }).fill('手工标签一')
    await page.getByLabel('备注', { exact: true }).fill('备注一')
    await page.getByRole('button', { name: '配置 第二份.txt', exact: true }).click()
    await page.getByLabel('物料名称', { exact: true }).fill('人工名称二')
    await first.click()
    await expect(page.getByLabel('物料名称', { exact: true })).toHaveValue('人工名称一')
    await expect(page.getByLabel('标签', { exact: true })).toHaveValue('')
    await expect(page.locator('.tagbox')).toContainText('手工标签一')
    await expect(page.getByRole('textbox', { name: '备注', exact: true })).toHaveValue('备注一')
    await page.getByRole('button', { name: '确认入库', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(async () => (await api(root + '/materials')).total, { timeout: 25000 }).toBe(2)
    const firstRow = (await api(root + '/materials?keyword=' + encodeURIComponent('人工名称一'))).items[0]
    assert.equal(firstRow.remark, '备注一')
    assert.ok(firstRow.tags.includes('手工标签一'))
    assert.ok(firstRow.tags.includes('建筑'))

    const assets = new JSZip()
    assets.file('角色/正面.png', sample('ZIP 角色.png'))
    assets.file('说明.txt', '不在资产清单显示')
    await page.getByRole('button', { name: /资产库/ }).click()
    await page.getByRole('button', { name: '上传资产', exact: true }).last().click()
    await page.locator('input[type=file]').setInputFiles({
      name: '逐项资产.zip',
      mimeType: 'application/zip',
      buffer: await assets.generateAsync({ type: 'nodebuffer' }),
    })
    await expect(page.getByRole('button', { name: '配置 角色/正面.png', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: '配置 说明.txt', exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: '配置 角色/正面.png', exact: true }).click()
    await page.getByLabel('资产名称', { exact: true }).fill('ZIP 主角色')
    await page.getByRole('dialog').getByRole('combobox', { name: '资产类型' }).selectOption('character')
    await page.getByLabel('标签', { exact: true }).fill('资产标签')
    await page.getByRole('button', { name: '确认入库', exact: true }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(async () => (await api(root + '/entities')).total, { timeout: 25000 }).toBe(1)
    const asset = (await api(root + '/entities')).items[0]
    assert.equal(asset.name, 'ZIP 主角色')
    assert.equal(asset.type, 'character')
    assert.deepEqual(asset.tags, ['资产标签'])
    assert.deepEqual(errors, [])
    console.log('通过：ZIP 相对路径、逐项展开与折叠草稿、物料/资产真实入库')
  } finally {
    await browser.close()
  }
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
