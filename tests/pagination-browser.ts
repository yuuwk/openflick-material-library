import { chromium, expect } from '@playwright/test'
import { existsSync } from 'node:fs'
import { api, base, fixture } from './fixture'

fixture(async (db) => {
  const project = await api('/dramas', 'POST', { name: '分页验证', episodeCount: 100 }, 201)
  await db.query(
    `INSERT INTO library_entity(id,drama_id,uploaded_by,name,type,kind,oss_key,file_name,updated_at)
  SELECT i,$1,'admin-id','资产'||i,'character','image','material-center/test/'||i,i||'.png',now()
  FROM generate_series(1,101) i`,
    [project.id],
  )
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  await db.query("UPDATE library_entity SET applicable_episodes = '34,4,1,6' WHERE id = 100")
  const browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH || (existsSync(chrome) ? chrome : undefined),
  })
  try {
    const page = await browser.newPage({ viewport: { width: 1679, height: 901 } })
    page.setDefaultTimeout(5000)
    await page.context().addCookies([{ url: base, name: 'auth-token', value: 'admin-id', httpOnly: true }])
    await page.route('**/material-center/test/**', (r) => r.abort())
    await page.goto(base + '/material-library')
    const button = (name: string | RegExp) => page.getByRole('button', { name, exact: true })
    await button(/^资产库/).click()
    await expect(button('查看 资产100').getByText('第 1,4,6… 集')).toBeVisible()
    const tiles = page.locator('.gallery article')
    await expect(tiles).toHaveCount(20)
    await expect
      .poll(() => tiles.evaluateAll((nodes) => new Set(nodes.map((n) => n.getBoundingClientRect().top)).size))
      .toBe(4)
    const searchHeight = () => page.locator('aside .searchbox').evaluate((n) => n.clientHeight)
    expect(await searchHeight()).toBeLessThan(50)
    await button('查看 资产101').click()
    const field = page.locator('.episode-field > .episode-box')
    const fieldHeight = await field.evaluate((n) => n.clientHeight)
    await button('适用集数').click()
    await expect(button('全集')).toHaveCSS('border-top-width', '1px')
    for (const episode of [12, 9, 4, 7, 5, 6, 8, 10, 11, 13]) await button('第' + episode + '集').click()
    await expect(button('第4集')).toHaveAttribute('aria-pressed', 'true')
    await expect(field.locator('.episode-chip')).toHaveText([
      '4',
      '5',
      '6',
      '7',
      '8',
      '9',
      '10',
      '11',
      '12',
      '13',
    ])
    await expect(button('第12集')).toHaveAttribute('aria-pressed', 'true')
    await expect(field).toHaveCSS('outline-color', 'rgb(190, 89, 62)')
    expect(
      await field.evaluate((n) => {
        const arrow = n.querySelector('.episode-trigger svg')
        return !!arrow && arrow.getBoundingClientRect().right < n.getBoundingClientRect().right
      }),
    ).toBe(true)
    expect(await field.evaluate((n) => n.clientHeight)).toBe(fieldHeight)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(field.locator('.episode-chip')).toHaveCount(10)
    await expect.poll(() => field.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true)
    await page.setViewportSize({ width: 1679, height: 901 })
    await page.keyboard.press('Escape')
    const strip = field.locator('.episode-strip')
    await strip.hover()
    await page.mouse.wheel(0, 180)
    await expect.poll(() => strip.evaluate((n) => n.scrollLeft)).toBeGreaterThan(0)
    await button('适用集数').click()
    const menu = page.getByRole('dialog', { name: '选择适用集数' })
    const clear = menu.getByRole('button', { name: '清空', exact: true })
    await clear.click()
    await expect(field.locator('.episode-chip')).toHaveCount(0)
    await menu.getByRole('button', { name: '全集', exact: true }).click()
    await clear.click()
    await expect(clear).toBeDisabled()
    await page.keyboard.press('Escape')
    await button('保存修改').click()
    await expect(button('查看 资产101').getByText('未指定')).toBeVisible()
    const height = await page.locator('main').evaluate((n) => n.clientHeight)
    await page.locator('.project-row').hover()
    await button('展开分页验证集数列表').click()
    await expect(page.locator('.episode-list .episode-select')).toHaveCount(100)
    expect(await searchHeight()).toBeLessThan(50)
    expect(await page.locator('aside').evaluate((n) => n.clientHeight)).toBe(height)
    expect(await page.locator('.projects').evaluate((n) => n.scrollHeight > n.clientHeight)).toBe(true)
    await page.getByText('全选本页', { exact: true }).click()
    await button('下一页').click()
    await expect(page.getByText('第 21–40 项，共 101 项')).toBeVisible()
    await expect(page.locator('.gallery input:checked')).toHaveCount(0)
    await page.getByLabel('跳转页码').fill('6')
    await button('跳转').click()
    await expect(tiles).toHaveCount(1)
    await expect(button('下一页')).toBeDisabled()
    await button('上一页').click()
    await expect(tiles).toHaveCount(20)
    await db.query(
      "UPDATE library_entity SET applicable_episodes = CASE id WHEN 101 THEN '1,51' ELSE '51' END WHERE id IN (100,101)",
    )
    await db.query(
      `INSERT INTO library_material
      (id, drama_id, uploaded_by, client_id, name, file_name, kind, applicable_episodes, updated_at)
      VALUES (1, $1, 'admin-id', 'test', '测试物料', 'sample.png', 'image', '2,40,51', now())`,
      [project.id],
    )
    await api('/dramas/' + project.id, 'PATCH', { name: '分页验证', episodeCount: 40 })
    await page.reload()
    await button(/^资产库/).click()
    await button('查看 资产101').click()
    await expect(page.locator('.episode-field > .episode-box .episode-chip')).toHaveText(['1'])
    await button('适用集数').click()
    await expect(page.locator('.episode-grid button')).toHaveCount(40)
    await expect(button('第41集')).toHaveCount(0)
    await api('/dramas/' + project.id, 'PATCH', { name: '分页验证', episodeCount: 52 })
    expect(
      (await db.query('SELECT applicable_episodes FROM library_entity WHERE id >= 99 ORDER BY id')).rows.map(
        (row) => row.applicable_episodes,
      ),
    ).toEqual(['-1', null, '1'])
    expect(
      (await db.query('SELECT applicable_episodes FROM library_material WHERE id = 1')).rows[0]
        .applicable_episodes,
    ).toBe('2,40')
    await page.reload()
    await button(/^资产库/).click()
    await button('查看 资产101').click()
    await button('适用集数').click()
    const rangeButtons = page.locator('.episode-ranges button')
    await expect(rangeButtons).toHaveText(['全集', '清空', '1–50', '51–52'])
    const aligned = () =>
      rangeButtons.evaluateAll(
        (buttons) => new Set(buttons.map((button) => Math.round(button.getBoundingClientRect().top))).size,
      )
    expect(await aligned()).toBe(1)
    expect(await page.locator('.episode-ranges').evaluate((n) => n.scrollWidth <= n.clientWidth)).toBe(true)
    await button('51–52').click()
    await expect(page.locator('.episode-grid button')).toHaveCount(2)
    expect(await aligned()).toBe(1)
    await page.keyboard.press('Escape')
    await button('关闭').click()
    await button('新建项目').click()
    const total = page.getByLabel('项目集数')
    const episodeName = page.getByRole('textbox', { name: '分集名称' })
    const picker = button('选择命名集数')
    await expect(picker).toBeDisabled()
    await total.fill('错误')
    await expect(episodeName).toBeDisabled()
    await total.fill('3')
    await expect(picker).toBeDisabled()
    await page.getByLabel('项目名称').fill('集数命名验证')
    const projectName = page.getByLabel('项目名称')
    const [projectBox, countBox, pickerBox, episodeNameBox] = await Promise.all([
      projectName.boundingBox(),
      total.boundingBox(),
      picker.boundingBox(),
      episodeName.boundingBox(),
    ])
    expect(pickerBox!.x + pickerBox!.width).toBeCloseTo(projectBox!.x + projectBox!.width, 0)
    expect(episodeNameBox!.x).toBeCloseTo(countBox!.x, 0)
    expect(episodeNameBox!.width).toBeCloseTo(countBox!.width, 0)
    await picker.click()
    await expect(page.getByText('绿色集数代表已命名')).toBeVisible()
    await expect(page.locator('.episode-grid button')).toHaveCount(3)
    await button('第2集').click()
    await episodeName.fill('重逢')
    await total.click()
    await total.press('Control+a')
    await total.press('Backspace')
    await expect(total).toHaveValue('')
    await expect(episodeName).toBeDisabled()
    await page.getByLabel('项目说明').click()
    await expect(total).toHaveValue('3')
    await expect(episodeName).toHaveValue('重逢')
    await total.fill('4')
    await page.getByLabel('项目说明').click()
    await expect(episodeName).toHaveValue('重逢')
    await picker.click()
    await expect(page.locator('.episode-grid button')).toHaveCount(4)
    await button('第4集').click()
    await episodeName.fill('尾声')
    await button('创建项目').click()
    await button('编辑项目').click()
    await picker.click()
    const namedEpisode = button('第2集 · 重逢')
    await expect(namedEpisode).toHaveCSS('background-color', 'rgb(228, 242, 228)')
    await namedEpisode.click()
    await expect(episodeName).toHaveValue('重逢')
    await total.fill('2')
    await page.getByLabel('项目说明').click()
    await expect(episodeName).toHaveValue('重逢')
    await button('保存').click()
    await expect
      .poll(async () => {
        const { items } = await api('/dramas')
        return items.find((item: { name: string }) => item.name === '集数命名验证')?.episodeNames
      })
      .toEqual({ '2': '重逢' })
    const projectRow = page.locator('.project-row').filter({ hasText: '集数命名验证' })
    await projectRow.hover()
    await button('展开集数命名验证集数列表').click()
    const episodeRow = page.locator('.episode-row').filter({ hasText: '重逢' })
    const editEpisode = button('编辑第2集名称')
    await episodeRow.locator('.episode-select').click()
    await expect(editEpisode).toHaveCSS('opacity', '1')
    await page.mouse.move(1200, 90)
    await expect(editEpisode).toHaveCSS('opacity', '0')
    await page.keyboard.press('Tab')
    await expect(editEpisode).toBeFocused()
    await expect(editEpisode).toHaveCSS('opacity', '1')
    await episodeRow.hover()
    await button('编辑第2集名称').click()
    const inlineName = page.getByRole('textbox', { name: '第 2 集名称', exact: true })
    await expect(inlineName).toHaveValue('重逢')
    await inlineName.fill('取消这次修改')
    await inlineName.press('Escape')
    await expect(episodeRow.locator('.episode-name')).toHaveText('· 重逢')
    await button('编辑第2集名称').click()
    const longName = '很长的分集名称'.repeat(10)
    await inlineName.fill(longName)
    await inlineName.press('Enter')
    const savedRow = page.locator('.episode-row').filter({ hasText: longName })
    await expect(savedRow.locator('.episode-name')).toHaveAttribute('title', longName)
    await expect(savedRow.locator('small')).toHaveText('0')
    expect(
      await savedRow.locator('.episode-name').evaluate((node) => node.scrollWidth > node.clientWidth),
    ).toBe(true)
    const namedProject = (await api('/dramas')).items.find(
      (item: { name: string }) => item.name === '集数命名验证',
    )
    expect(namedProject.episodeNames).toEqual({ '2': longName })
    await api('/dramas/' + namedProject.id + '/episode-name', 'PATCH', { episode: 3, name: '超出范围' }, 400)
    console.log('分页、四行布局、跨页清空选择和侧栏滚动验证通过')
  } finally {
    await browser.close()
  }
}).catch((error) => {
  console.error(error)
  process.exitCode = 1
})
