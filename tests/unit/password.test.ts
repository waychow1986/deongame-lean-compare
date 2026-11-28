import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../server/password.js';

describe('密码哈希', () => {
  it('只存哈希，正确密码通过、错误密码失败', async () => {
    const h = await hashPassword('秘密pw');
    expect(h).not.toContain('秘密pw');
    expect(h.startsWith('scrypt$16384$8$1$')).toBe(true);
    expect(await verifyPassword('秘密pw', h)).toBe(true);
    expect(await verifyPassword('wrong', h)).toBe(false);
  });
});
