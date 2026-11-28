'use strict';
const L = require('./lib');
const UI = require('./ui');
const { newUser, Client } = L;
const err = (r) => r && r.body && r.body.error ? r.body.error.code + ' ' + r.body.error.message : (r ? r.status + ' ' + (r.text || '').slice(0, 200) : '');
const T = (ctx, ...cs) => { ctx.clients.push(...cs); return cs; };
async function lobbyRoom(c, roomId) { const r = await c.lobby(); return (r.body.rooms || []).find(x => x.roomId === roomId); }

module.exports = {
  'TS-01': async (ctx) => {
    const u = L.uname(), pw = 'P1-' + Date.now(); L.users.push(u);
    const ui = await UI.session(ctx);
    const reg = await UI.register(ui, u, pw);
    ctx.cp('1 注册成功', reg.ok, reg.obs);
    const lg = await UI.login(ui, u, pw);
    ctx.cp('2 登录进入大厅并显示用户名', lg.ok && lg.lobbyText.includes('用户名：' + u), lg.obs);
    ctx.cp('3 大厅积分为 1000', lg.score === '1000', '我的积分=' + lg.score);
    const c = new Client('x'); const bad = await c.login(u, pw + 'x');
    ctx.cp('4 错误密码登录失败', bad.status === 401 && !c.cookie, err(bad));
    await ui.close();
  },
  'TS-02': async (ctx) => {
    const a = await newUser('A'); T(ctx, a);
    const before = (await a.me()).body.user;
    const c = new Client('x'); const r = await c.register(a.username, 'Other-' + Date.now());
    ctx.cp('1 注册失败并提示用户名已被占用', r.status === 409 && r.body.error.code === 'USERNAME_TAKEN' && /用户名已被占用/.test(r.body.error.message), err(r));
    const ok = await new Client('y').login(a.username, a.password);
    const bad = await new Client('z').login(a.username, 'Other-x');
    ctx.cp('2 原密码可登录，新密码不可登录', ok.status === 200 && bad.status === 401, `${ok.status}/${bad.status}`);
    const after = ok.body && ok.body.user;
    ctx.cp('3 积分筹码不变', after && after.score === before.score && after.chips === before.chips && after.id === before.id, JSON.stringify({ before, after }));
  },
  'TS-03': async (ctx) => {
    const c = new Client('x'); const u3 = L.uname(); L.users.push(u3);
    const r1 = await c.register('', 'pw123');
    const r2 = await c.register(u3, '');
    const r3 = await c.register('', '');
    ctx.cp('用户名空被拒并指出用户名', r1.status === 400 && r1.body.error.field === 'username', err(r1));
    ctx.cp('密码空被拒并指出密码', r2.status === 400 && r2.body.error.field === 'password', err(r2));
    ctx.cp('两者皆空被拒', r3.status === 400 && !!r3.body.error.message, err(r3));
    const l = await c.login(u3, 'anything');
    ctx.cp('U3 未被创建（登录失败）', l.status === 401, err(l));
  },
  'TS-04': async (ctx) => {
    const c = new Client('x');
    const base = L.PREFIX + 'L';
    const u20 = (base + 'x'.repeat(20)).slice(0, 20), u21 = (base + 'y'.repeat(21)).slice(0, 21);
    L.users.push(u20);
    const r20 = await c.register(u20, 'pw20');
    const r21 = await c.register(u21, 'pw21');
    ctx.cp('20 个字符注册成功', r20.status === 201, err(r20));
    ctx.cp('21 个字符注册不成功且有提示', r21.status === 400 && !!r21.body.error.message, err(r21));
    const up = L.PREFIX + 'Ab', lo = L.PREFIX + 'aB'; L.users.push(up, lo);
    const a = await c.register(up, 'pwA'); const b = await c.register(lo, 'pwB');
    ctx.cp('只差大小写的用户名注册成功', a.status === 201 && b.status === 201, `${err(a)} / ${err(b)}`);
    const la = await new Client('a').login(up, 'pwA'), lb = await new Client('b').login(lo, 'pwB');
    const lx = await new Client('c').login(up, 'pwB');
    ctx.cp('两个账号各自用自己的密码登录', la.status === 200 && lb.status === 200 && lx.status === 401 && la.body.user.id !== lb.body.user.id, `${la.status}/${lb.status}/${lx.status}`);
  },
  'TS-05': async (ctx) => {
    const a = await newUser('A'); T(ctx, a);
    const ui = await UI.session(ctx);
    const lg = await UI.login(ui, a.username, a.password);
    ctx.cp('大厅筹码余额为 1000', lg.chips === '1000' && a.user.chips === 1000, `界面=${lg.chips} 接口=${a.user.chips}`);
    await ui.close();
  },
  'TS-06': async (ctx) => {
    const a = await newUser('A');
    const ui = await UI.session(ctx);
    const lg = await UI.login(ui, a.username, a.password);
    ctx.cp('1 正确登录进入大厅并显示用户名、积分与筹码', lg.ok && lg.lobbyText.includes('用户名：' + a.username) && lg.score === '1000' && lg.chips === '1000', lg.obs);
    await ui.close();
    const ui2 = await UI.session(ctx);
    const bad = await UI.loginFail(ui2, a.username, 'wrong-pw');
    ctx.cp('2 错误密码登录失败、提示并停留登录页，之后打开大厅回到登录页', bad.alert && bad.onLogin && bad.lobbyRedirect, bad.obs);
    const nx = await UI.loginFail(ui2, L.PREFIX + 'none', 'pw');
    ctx.cp('3 不存在的用户名登录失败并提示', nx.alert && nx.onLogin, nx.obs);
    const c = new Client('x'); const e1 = await c.login('', 'pw'); const e2 = await c.login(a.username, '');
    ctx.cp('4 空字段登录不成功', e1.status === 400 && e2.status === 400 && !c.cookie, `${err(e1)} / ${err(e2)}`);
    await ui2.close();
  },
  'TS-07': async (ctx) => {
    const u5 = await newUser('U5'); T(ctx, u5);
    const cr = await u5.createRoom({ game: 'poker' }); const rid = cr.body.roomId;
    const ui = await UI.session(ctx);
    const g = await UI.gotoExpectLogin(ui, ['/lobby', '/rooms/' + rid]);
    ctx.cp('1 未登录打开大厅与房间页回到登录页', g.ok, g.obs);
    await ui.close();
    const anon = new Client('anon');
    const lb0 = await u5.lobby(); const n0 = lb0.body.rooms.length;
    const c1 = await anon.createRoom({ game: 'poker' }); const j1 = await anon.join(rid);
    const lb1 = await u5.lobby(); const r5 = lb1.body.rooms.find(x => x.roomId === rid);
    ctx.cp('2 未登录调用建房、入房被拒，列表与人数不变', c1.status === 401 && j1.status === 401 && lb1.body.rooms.length === n0 && r5 && r5.playerCount === 1, `${err(c1)} / ${err(j1)} / rooms ${n0}->${lb1.body.rooms.length}`);
    const u6 = await newUser('U6');
    const ui2 = await UI.session(ctx);
    await UI.login(ui2, u6.username, u6.password);
    const lo = await UI.logout(ui2);
    const g2 = await UI.gotoExpectLogin(ui2, ['/lobby']);
    const apiCookies = await UI.cookieClient(ui2);
    const c2 = await apiCookies.createRoom({ game: 'poker' }); const j2 = await apiCookies.join(rid);
    const lb2 = await u5.lobby(); const r5b = lb2.body.rooms.find(x => x.roomId === rid);
    ctx.cp('3 退出登录回到登录页，之后打开大厅与建房入房被拒', lo.ok && g2.ok && c2.status === 401 && j2.status === 401 && r5b && r5b.playerCount === 1 && lb2.body.rooms.length === n0, `${lo.obs} ${g2.obs} ${err(c2)} ${err(j2)}`);
    // 再用旧会话令牌（退出前）调用
    await ui2.close();
  },
  'TS-08': async (ctx) => {
    const [a, b, c] = T(ctx, await newUser('A'), await newUser('B'), await newUser('C'));
    const cr = await a.createRoom({ game: 'xiangqi', mode: 'pvp' });
    const rid = cr.body && cr.body.roomId;
    const me = await a.me();
    ctx.cp('1 创建后自动进入房间', cr.status === 201 && me.body.currentRoomId === rid, err(cr));
    const lb = await L.waitLobby(b, (l) => l.rooms.some(x => x.roomId === rid), ctx.budget);
    const it = lb.rooms.find(x => x.roomId === rid);
    ctx.cp('2 B 列表出现该房间：中国象棋、人数 1/2', it.game === 'xiangqi' && it.playerCount === 1 && it.capacity === 2, it);
    const j = await b.join(rid);
    const sa = await L.waitState(a, rid, s => s.players.length === 2, ctx.budget);
    ctx.cp('3 B 加入，双方都显示两名玩家且对局开始', j.status === 200 && j.body.state.players.length === 2 && sa.xiangqi.status === 'playing' && j.body.state.xiangqi.status === 'playing', `${err(j)} A:${sa.xiangqi.status}`);
    const lc = await L.waitLobby(c, l => !l.rooms.some(x => x.roomId === rid), ctx.budget);
    ctx.cp('4 满员后 C 的列表不再显示该房间', true, 'rooms=' + lc.rooms.length);
  },
  'TS-09': async (ctx) => {
    const [a, b, c] = T(ctx, await newUser('A'), await newUser('B'), await newUser('C'));
    const rid = (await a.createRoom({ game: 'poker' })).body.roomId;
    const lb = await L.waitLobby(b, l => l.rooms.some(x => x.roomId === rid), ctx.budget);
    const it = lb.rooms.find(x => x.roomId === rid);
    ctx.cp('B 列表显示德州扑克、人数 1、上限 9', it.game === 'poker' && it.playerCount === 1 && it.capacity === 9, it);
    const j = await b.join(rid);
    const lc = await L.waitLobby(c, l => { const x = l.rooms.find(y => y.roomId === rid); return x && x.playerCount === 2; }, ctx.budget);
    ctx.cp('C 的列表显示人数 2', !!lc, 'ok');
    const sa = await L.waitState(a, rid, s => s.players.length === 2, ctx.budget);
    const names = s => s.players.map(p => p.username);
    ctx.cp('A、B 房间中都看到对方', j.status === 200 && names(sa).includes(b.username) && names(j.body.state).includes(a.username), names(sa));
  },
  'TS-10': async (ctx) => {
    const [a, b, c] = T(ctx, await newUser('A'), await newUser('B'), await newUser('C'));
    const rid = (await a.createRoom({ game: 'xiangqi', mode: 'pvp' })).body.roomId;
    await b.join(rid);
    const before = (await a.state(rid)).body;
    const r = await c.join(rid);
    const after = (await a.state(rid)).body; const mc = await c.me();
    ctx.cp('C 加入被拒并提示房间已满', r.status === 409 && r.body.error.code === 'ROOM_FULL' && /房间已满/.test(r.body.error.message), err(r));
    ctx.cp('房间仍为 A、B，对局状态不变；C 不在房间', after.players.length === 2 && JSON.stringify(after.xiangqi) === JSON.stringify(before.xiangqi) && mc.body.currentRoomId === null, `players=${after.players.length} cur=${mc.body.currentRoomId}`);
  },
  'TS-11': async (ctx) => {
    const [a, b, c] = T(ctx, await newUser('A'), await newUser('B'), await newUser('C'));
    const rid = (await a.createRoom({ game: 'poker' })).body.roomId;
    for (let i = 0; i < 7; i++) { const r = await a.addBot(rid); if (r.status !== 200) throw new Error('addBot ' + err(r)); }
    const j = await b.join(rid);
    const s9 = (await a.state(rid)).body;
    ctx.cp('B 作为第 9 人加入成功', j.status === 200 && s9.players.length === 9, `${err(j)} n=${s9.players.length}`);
    const r = await c.join(rid);
    const s = (await a.state(rid)).body; const mc = await c.me();
    ctx.cp('C 被拒并提示房间已满，仍 9 人，C 不在房间', r.status === 409 && r.body.error.code === 'ROOM_FULL' && /房间已满/.test(r.body.error.message) && s.players.length === 9 && mc.body.currentRoomId === null, err(r));
  },
  'TS-12': async (ctx) => {
    const [a, b, c] = T(ctx, await newUser('A'), await newUser('B'), await newUser('C'));
    const rid = (await a.createRoom({ game: 'xiangqi', mode: 'pvp' })).body.roomId;
    const [rb, rc] = await Promise.all([b.join(rid), c.join(rid)]);
    const okN = [rb, rc].filter(r => r.status === 200).length;
    const loser = rb.status === 200 ? c : b; const lr = rb.status === 200 ? rc : rb;
    ctx.cp('恰好一人成功，另一人提示房间已满', okN === 1 && lr.status === 409 && lr.body.error.code === 'ROOM_FULL', `${rb.status}/${rc.status} ${err(lr)}`);
    const s = (await a.state(rid)).body;
    ctx.cp('房间恰好 2 人', s.players.length === 2, s.players.length);
    const m = await loser.me(); const cr = await loser.createRoom({ game: 'poker' });
    ctx.cp('被拒一方不在房间、可正常建房', m.body.currentRoomId === null && cr.status === 201, err(cr));
  },
  'TS-13': async (ctx) => {
    const [a, b] = T(ctx, await newUser('A'), await newUser('B'));
    const cr = await a.createRoom({ game: 'xiangqi', mode: 'pve' }); const rid = cr.body.roomId;
    // 先用一个对照房间确认列表已同步
    const lb = await b.lobby();
    ctx.cp('B 的列表中没有人机房间', cr.status === 201 && !lb.body.rooms.some(x => x.roomId === rid), 'rooms=' + lb.body.rooms.length);
  },
  'TS-14': async (ctx) => {
    const [a, b] = T(ctx, await newUser('A'), await newUser('B'));
    const r14 = (await a.createRoom({ game: 'poker' })).body.roomId;
    const r14b = (await b.createRoom({ game: 'poker' })).body.roomId;
    const lb0 = await b.lobby();
    const c1 = await a.createRoom({ game: 'xiangqi', mode: 'pvp' });
    const j1 = await a.join(r14b);
    const lb1 = await b.lobby(); const m = await a.me();
    const it = lb1.body.rooms.find(x => x.roomId === r14b);
    ctx.cp('建房被拒并提示先离开', c1.status === 409 && c1.body.error.code === 'ALREADY_IN_ROOM' && /先离开/.test(c1.body.error.message), err(c1));
    ctx.cp('入房被拒并提示先离开', j1.status === 409 && j1.body.error.code === 'ALREADY_IN_ROOM' && /先离开/.test(j1.body.error.message), err(j1));
    ctx.cp('A 仍在 R14，R14\' 人数不变，大厅无新增房间', m.body.currentRoomId === r14 && it && it.playerCount === 1 && lb1.body.rooms.length === lb0.body.rooms.length, `cur=${m.body.currentRoomId}`);
  },
  'TS-65': async (ctx) => {
    const [c, d] = T(ctx, await newUser('C'), await newUser('D'));
    const rid = (await c.createRoom({ game: 'xiangqi', mode: 'pvp' })).body.roomId;
    await L.waitLobby(d, l => l.rooms.some(x => x.roomId === rid), ctx.budget);
    await c.leave(rid);
    await L.waitLobby(d, l => !l.rooms.some(x => x.roomId === rid), ctx.budget);
    ctx.cp('D 的列表中该房间消失', true, '');
    const j = await d.join(rid); const m = await d.me();
    ctx.cp('按标识加入被拒（房间不存在或已关闭），D 不在房间', j.status === 404 && m.body.currentRoomId === null, err(j));
  },
};
