import { randomBytes } from 'node:crypto';
import { expect, Page, TestInfo } from '@playwright/test';

export function username(info: TestInfo, tag: string): string {
  const prefix = process.env.E2E_PREFIX ?? 'e2e';
  return `${prefix}${info.project.name[0]}${tag}${randomBytes(2).toString('hex')}`.slice(0, 20);
}

/** 经界面注册并登录，进入大厅 */
export async function registerAndLogin(page: Page, name: string, password = 'pw-123'): Promise<void> {
  await page.goto('/register');
  await page.getByRole('textbox', { name: '用户名' }).fill(name);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '注册' }).click();
  await expect(page.getByRole('alert')).toHaveText('注册成功，请登录');
  await page.getByRole('textbox', { name: '用户名' }).fill(name);
  await page.getByLabel('密码').fill(password);
  await page.getByRole('button', { name: '登录' }).click();
  await expect(page.getByRole('region', { name: '我的信息' })).toContainText(`用户名：${name}`);
}

export async function shot(page: Page, info: TestInfo, name: string): Promise<void> {
  if (process.env.E2E_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.E2E_SCREENSHOT_DIR}/${info.project.name}-${name}.png`, fullPage: true });
  }
}
