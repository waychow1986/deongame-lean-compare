import { expect, test } from '@playwright/test';
import { registerAndLogin, shot, username } from './helpers.js';

test('和电脑下象棋：走一步后电脑应着', async ({ page }, info) => {
  await registerAndLogin(page, username(info, 'v'));
  await page.getByRole('button', { name: '创建象棋人机房间' }).click();
  const status = page.getByRole('status', { name: '对局状态' });
  await expect(status).toHaveText('轮到你走棋');
  const board = page.getByRole('grid', { name: '棋盘' });
  await board.getByRole('button', { name: 'a3 红方暗子' }).click();
  await expect(board.getByRole('button', { name: 'a3 红方暗子' })).toHaveAttribute('aria-pressed', 'true');
  await board.getByRole('button', { name: 'a4 空' }).click();
  await expect(board.getByRole('button', { name: /^a4 红/ })).toBeVisible();
  await expect(status).toHaveText(/轮到你走棋/);
  await expect(board.getByRole('button', { name: /^(a|b|c|d|e|f|g|h|i)[0-9] 黑(车|马|象|士|炮|卒)$/ }).first()).toBeVisible();
  await shot(page, info, 'xiangqi-pve');
  await page.getByRole('button', { name: '提出求和' }).click();
  await expect(status).toContainText('对方拒绝了求和');
  await page.getByRole('button', { name: '离开房间' }).click();
  await expect(page.getByRole('status', { name: '我的积分' })).toHaveText('990');
});

test('德州扑克：加电脑开始一手牌并打到结束', async ({ page }, info) => {
  await registerAndLogin(page, username(info, 'k'));
  await page.getByRole('button', { name: '创建德州扑克房间' }).click();
  await expect(page.getByRole('status', { name: '牌局状态' })).toContainText('等待开始');
  await page.getByRole('button', { name: '添加电脑' }).click();
  await expect(page.getByRole('group', { name: /座位 1 电脑1/ })).toBeVisible();
  await page.getByRole('button', { name: '开始' }).click();
  const status = page.getByRole('status', { name: '牌局状态' });
  await expect(status).toHaveText(/轮到你行动|等待 电脑1 行动/);
  await shot(page, info, 'poker-inhand');
  for (let i = 0; i < 10; i++) {
    await expect(status).toHaveText(/轮到你行动|本手结束/);
    if ((await status.textContent())?.startsWith('本手结束')) break;
    const check = page.getByRole('button', { name: '过牌' });
    if (await check.isEnabled()) await check.click();
    else await page.getByRole('button', { name: /^跟注/ }).click();
    // 两人局真人为庄家：行动后轮到电脑或本手结束
    await expect(status).not.toHaveText('轮到你行动');
  }
  await expect(status).toContainText('本手结束');
  await expect(status).toContainText('余额');
  await shot(page, info, 'poker-result');
  await page.getByRole('button', { name: '离开房间' }).click();
  await expect(page.getByRole('status', { name: '我的筹码' })).toBeVisible();
});
