import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createTestViteServer } from './lib/create-test-vite-server.mjs';
import { mountMedia } from './lib/media-dom.mjs';
import { deferred, mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { flush, hookFixture } from './lib/workbench-hook-harness.mjs';
import { captureOnelinkCallback, rememberOnelinkFlow } from '../src/utils/OnelinkLoginFlow.js';
import { notifyWechatBindingResult, readWechatBindingResult } from '../src/utils/WechatBindingFlow.js';
import { applySeedanceReferencePreview, toSeedanceMaterialCard, toSeedanceReference } from '../src/components/assets/SeedanceMaterialView.js';
import { materialImportReceipt } from '../src/components/assets/AssetLibraryUtils.js';
import { assetPickerMaterialReason } from '../src/components/assets/AssetPickerData.js';

const [{ readWechatReturnQrId }, { openMaterialAuthSession, forgetMaterialAuthSession }, { validateSeedanceUpload }, auth, user, materials] = await Promise.all([
  import('../src/components/auth/WechatQrFlow.js'),
  import('../src/components/assets/SeedanceAuthSession.js'),
  import('../src/components/assets/SeedanceUploadValidation.js'),
  import('../src/api/auth.js'),
  import('../src/api/user.js'),
  import('../src/api/liveMaterials.js'),
]);

const localId = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [groupId, materialId, assetId, sessionId, operationId, nextGroupId, nextOperationId, qrId] =
  Array.from({ length: 8 }, (_, index) => localId(index + 1));
const origin = 'https://w2.invalid';
const identity = { userId: localId(20), sessionId: localId(21) };
const profile = { userId: identity.userId, onelinkBound: true, wechatBound: true, name: '测试账号', displayId: 'miioo_example' };
const profilePath = '/api/v1/me/profile?view=display';
const onelinkPath = '/api/auth/onelink';
const candidateToken = 'local-candidate';
const groupPath = '/api/v1/materials/groups';
const authPath = '/api/v1/materials/auth-sessions';
const itemPath = '/api/v1/materials/items/' + materialId;
const resolvePath = '/api/v1/assets/resolve';
const group = {
  groupId, type: 'aigc', name: '虚拟素材组', state: 'ready', authStatus: 'not_applicable',
  revision: 3, materialCount: 1, coverMaterials: [], lastSyncedAt: null, lastSyncStatus: null, lastSyncErrorCode: null,
};
const material = {
  materialId, groupId, sourceAssetId: assetId, assetType: 'image', name: 'portrait.png',
  state: 'active', revision: 4, lastSyncedAt: null, errorCode: null, errorMessage: null, pollAfterMs: 0,
};
const operation = {
  operationId, kind: 'create_group', state: 'succeeded', resultLocalId: groupId, errorCode: null, errorMessage: null, pollAfterMs: 0,
};
const authSession = {
  sessionId, expiresAt: '2099-12-31T00:00:00Z', state: 'pending', pollAfterMs: 3000, errorCode: null,
  launchUrl: origin + authPath + '/' + sessionId + '/launch',
};
const failure = (status, code) => () => Response.json({ error: { code, message: '测试反馈', requestId: 'w2-request' } }, { status });
const session = createdAt => ({ session: { id: identity.sessionId, createdAt }, user: { id: identity.userId } });

test.beforeEach(() => request.setAuthSession(identity));

function verifyCalls(calls, expected) {
  assert.equal(calls.length, expected.length);
  for (const [index, [method, path, body]] of expected.entries()) {
    const { url, options } = calls[index];
    assert.equal(url, path);
    assert.equal(options.method ?? 'GET', method);
    assert.equal(options.credentials, 'include');
    assert.equal(options.headers.has('Authorization'), false);
    if (body === undefined) assert.equal(options.body, undefined);
    else assert.deepEqual(JSON.parse(options.body), body);
  }
}

let imported = 0;
async function openOneLink(intent = 'login', result = 'choose_account') {
  const flowId = localId(22);
  const navigation = [];
  globalThis.window = Object.assign(new EventTarget(), {
    localStorage: storage(), sessionStorage: storage(),
    location: { href: origin + '/onelink/callback?flow=' + flowId + '&onelink_result=' + result, origin, assign: url => navigation.push(url) },
    history: { replaceState: (_state, _title, path) => { window.location.href = origin + path; } },
  });
  rememberOnelinkFlow({ id: flowId, intent, expiresAt: Date.now() + 600000 });
  const api = await import('../src/api/OnelinkAuth.js?w2=' + ++imported);
  return { api, flowId, navigation };
}

for (const path of ['create', 'otp', 'recent', 'bind_current']) {
  test('OneLink 四种归属动作与回读资料 ' + path, async () => {
    const { api, flowId } = await openOneLink(path === 'bind_current' ? 'bind' : 'login');
    const action = path === 'otp' || path === 'recent' ? 'link_existing' : path;
    const receipt = { status: true, action, userId: identity.userId };
    const pending = { status: 'candidate_ready', intent: 'login', candidateToken };
    const responses = [
      ...(path === 'otp' ? [pending, { status: true }] : []),
      ...(path === 'recent' ? [session(new Date().toISOString())] : []),
      receipt, ...(path === 'bind_current' ? [] : [identity]), profile,
    ];
    const calls = mockFetch(responses);
    const phone = { candidateToken, phoneNumber: '+8613800000000', code: '123456' };
    if (path === 'create') await api.apiCreateOnelinkAccount(flowId, candidateToken);
    if (path === 'otp') {
      await api.apiSendOnelinkExistingOtp(flowId, candidateToken, phone.phoneNumber);
      await api.apiLinkOnelinkAccount(flowId, phone);
    }
    if (path === 'recent') await api.apiLinkOnelinkRecentAccount(flowId, candidateToken, { expectedIdentity: identity });
    if (path === 'bind_current') await api.apiBindCurrentOnelinkAccount(flowId, candidateToken);
    assert.deepEqual(await api.apiRefreshOnelinkProfile(identity.userId), profile);
    verifyCalls(calls, [
      ...(path === 'otp' ? [
        ['GET', onelinkPath + '/pending'], ['POST', onelinkPath + '/existing/send-otp', { phoneNumber: phone.phoneNumber }],
      ] : []),
      ...(path === 'recent' ? [['GET', '/api/auth/get-session']] : []),
      ['POST', onelinkPath + '/complete', path === 'otp' ? { action, ...phone } : { action, candidateToken }],
      ...(path === 'bind_current' ? [] : [['GET', '/api/v1/me']]), ['GET', profilePath],
    ]);
  });
}

test('近期会话必须在本次开始后取得，确认时换号无写入', async () => {
  const { api, flowId } = await openOneLink();
  const started = Date.now() - 60000;
  const calls = mockFetch([
    session(new Date(started - 30000).toISOString()), session(new Date(started + 5000).toISOString()), profile,
    { ...session(new Date().toISOString()), session: { id: 'other-session' } },
  ]);
  const expiresAt = new Date(started + 600000).toISOString();
  assert.equal(await api.apiReadRecentOnelinkTarget(expiresAt), null);
  const target = await api.apiReadRecentOnelinkTarget(expiresAt);
  assert.equal(target.userId, identity.userId);
  await assert.rejects(api.apiLinkOnelinkRecentAccount(flowId, candidateToken, { expectedIdentity: target }), { code: 'ONELINK_TARGET_CHANGED' });
  verifyCalls(calls, [
    ['GET', '/api/auth/get-session'], ['GET', '/api/auth/get-session'], ['GET', profilePath], ['GET', '/api/auth/get-session'],
  ]);
});

test('有成功回执但身份读取失败时重读，不重发关联', async () => {
  const { api, flowId } = await openOneLink();
  const receipt = { status: true, action: 'link_existing', userId: identity.userId };
  const phone = { candidateToken, phoneNumber: '+8613800000000', code: '123456' };
  const calls = mockFetch([receipt, failure(503, 'AUTH_UNAVAILABLE'), identity, profile]);
  await assert.rejects(api.apiLinkOnelinkAccount(flowId, phone), { code: 'AUTH_UNAVAILABLE' });
  assert.deepEqual(await api.apiLinkOnelinkAccount(flowId, phone), receipt);
  await api.apiRefreshOnelinkProfile(receipt.userId);
  verifyCalls(calls, [['POST', onelinkPath + '/complete', { action: 'link_existing', ...phone }],
    ['GET', '/api/v1/me'], ['GET', '/api/v1/me'], ['GET', profilePath]]);
});

for (const result of ['logged_in', 'bound']) {
  test(result + ' 清理地址并按 Cookie、身份和绑定资料验证', async () => {
    const { api, flowId } = await openOneLink(result === 'bound' ? 'bind' : 'login', result);
    assert.equal(captureOnelinkCallback(window).result, result);
    assert.equal(window.location.href, origin + '/onelink/callback');
    const calls = mockFetch([session(), identity, { ...profile, onelinkBound: false }, session(), identity, profile]);
    await assert.rejects(api.verifyOnelinkCallbackSession(flowId), /关联状态未确认/);
    assert.deepEqual(await api.verifyOnelinkCallbackSession(flowId), identity);
    verifyCalls(calls, [...Array(2)].flatMap(() => [['GET', '/api/auth/get-session'], ['GET', '/api/v1/me'], ['GET', profilePath]]));
  });
}

test('取消只提交空对象，503 保留两类授权不可用状态', async () => {
  const { api, flowId, navigation } = await openOneLink();
  const calls = mockFetch([{ ok: true }, failure(503, 'ONELINK_UNAVAILABLE'), failure(503, 'WECHAT_UNAVAILABLE')]);
  assert.deepEqual(await api.apiCancelOnelink(flowId), { ok: true });
  await assert.rejects(api.startOnelinkLogin(), { status: 503, code: 'ONELINK_UNAVAILABLE' });
  await assert.rejects(auth.apiStartWechatBinding({ origin }), { status: 503, code: 'WECHAT_UNAVAILABLE', requestId: 'w2-request' });
  assert.deepEqual(navigation, []);
  assert.deepEqual(JSON.parse(calls[0].options.body), {});
  assert.deepEqual(JSON.parse(calls[2].options.body), { provider: 'wechat' });
});

test('微信绑定与两个无体解绑使用各自契约，409 提示仍需另一种登录方式', async () => {
  const callbackURL = '/auth/wechat/link-complete';
  const url = new URL('https://open.weixin.qq.com/connect/qrconnect');
  url.searchParams.set('redirect_uri', origin + '/api/auth/callback/wechat');
  const calls = mockFetch([
    { url: url.href, redirect: false }, failure(409, 'LAST_LOGIN_METHOD'), { status: true }, { ...profile, wechatBound: false },
    failure(409, 'LAST_LOGIN_METHOD'), { status: true }, { ...profile, onelinkBound: false },
  ]);
  assert.equal(await auth.apiStartWechatBinding({ callbackURL, origin }), url.href);
  for (const [provider, unbind] of [['wechat', user.apiUnbindWechat], ['onelink', user.apiUnbindOnelink]]) {
    await assert.rejects(unbind(), { status: 409, code: 'LAST_LOGIN_METHOD', message: /唯一可用的登录方式/ });
    assert.equal((await unbind())[provider + 'Bound'], false);
  }
  verifyCalls(calls, [
    ['POST', '/api/auth/link-social', { provider: 'wechat', callbackURL }],
    ['DELETE', '/api/v1/me/wechat'], ['DELETE', '/api/v1/me/wechat'], ['GET', profilePath],
    ['DELETE', '/api/v1/me/onelink'], ['DELETE', '/api/v1/me/onelink'], ['GET', profilePath],
  ]);
});

test('微信真实顶层回跳从同标签恢复二维码编号，再按 Cookie 核对原候选', async () => {
  const tab = storage([['mio:wechat-qr', JSON.stringify({ id: qrId, expiresAt: Date.now() + 300000 })]]);
  const params = new URLSearchParams('wechat_result=choose_account');
  assert.equal(readWechatReturnQrId(params, storage()), null);
  const id = readWechatReturnQrId(params, tab);
  assert.equal(id, qrId);
  const candidate = { candidateToken: 'test-candidate' };
  const calls = mockFetch([candidate, { status: 'pending_confirm' }, candidate, { status: 'pending' }]);
  assert.deepEqual(await auth.apiGetWechatPendingForQr(id), candidate);
  await assert.rejects(auth.apiGetWechatPendingForQr(id), { code: 'WECHAT_QR_CANDIDATE_CHANGED' });
  verifyCalls(calls, [...Array(2)].flatMap(() => [['GET', '/api/auth/wechat/pending'], ['GET', '/api/auth/wechat/qr-session/' + qrId + '/poll']]));
});

test('微信绑定回调只通知原同源 iframe，错误只传代码且清理 URL', () => {
  const messages = [];
  let cleanPath;
  const frame = {};
  const browser = {
    parent: { postMessage: (...message) => messages.push(message) },
    location: { origin, search: '?error=SESSION_REQUIRED&unexpected=ignored' },
    history: { replaceState: (_state, _name, path) => { cleanPath = path; } },
  };
  notifyWechatBindingResult(browser);
  assert.equal(cleanPath, '/auth/wechat/link-complete');
  assert.equal(messages[0][1], origin);
  assert.deepEqual(messages[0][0], { type: 'mio:wechat-binding-complete', errorCode: 'SESSION_REQUIRED' });
  const event = { origin, source: frame, data: messages[0][0] };
  assert.match(readWechatBindingResult(event, frame, origin).error, /重新登录原账号/);
  assert.equal(readWechatBindingResult(event, {}, origin), null);
  assert.equal(readWechatBindingResult(event, frame, 'https://other.invalid'), null);
});

test('认证原会话先创建后恢复，unknown 只 GET 原编号并显式 refresh', async () => {
  const { launchUrl: ignored, ...withoutLaunch } = authSession;
  const unknown = { ...withoutLaunch, state: 'unknown' };
  const completed = { ...withoutLaunch, state: 'completed', groupId, pollAfterMs: 0 };
  const calls = mockFetch([authSession, unknown, completed, { ...group, type: 'real', authStatus: 'verified' }]);
  const first = await openMaterialAuthSession('owner-auth');
  assert.equal(first.session.launchUrl, authSession.launchUrl);
  assert.equal(first.session.pollAfterMs, 3000);
  const second = await openMaterialAuthSession('owner-auth');
  assert.equal(second.resumed, true);
  assert.equal(second.session.state, 'unknown');
  assert.equal(second.session.launchUrl, undefined);
  const final = await materials.apiRefreshLiveMaterialAuthSession(second.session.sessionId);
  assert.equal((await materials.apiGetLiveMaterialGroup(final.groupId)).groupId, groupId);
  const requestId = JSON.parse(calls[0].options.body).requestId;
  verifyCalls(calls, [
    ['POST', authPath, { requestId, source: 'materials', returnTarget: 'materials' }],
    ['GET', authPath + '/' + sessionId], ['POST', authPath + '/' + sessionId + '/refresh', {}],
    ['GET', groupPath + '/' + groupId],
  ]);
});

test('认证创建响应丢失后以同一 requestId 取回会话', async () => {
  const calls = mockFetch([() => { throw new TypeError('断网'); }, authSession]);
  await assert.rejects(openMaterialAuthSession('owner-lost'), /断网/);
  assert.equal((await openMaterialAuthSession('owner-lost')).session.sessionId, sessionId);
  assert.equal(calls[0].options.body, calls[1].options.body);
});

test('真人认证仅将创建接口的配置错误翻译为中文，保留状态、错误码和请求编号', async () => {
  for (const [status, code, message] of [
    [409, 'MATERIAL_AUTH_DISABLED', '真人认证暂未开启，请联系管理员。'],
    [409, 'MATERIAL_AUTH_UNAVAILABLE', '真人认证暂不可用，请联系管理员检查服务配置。'],
    [404, 'NOT_FOUND', '真人认证暂未开启，请联系管理员。'],
  ]) {
    mockFetch([failure(status, code)]);
    await assert.rejects(materials.apiCreateLiveMaterialAuthSession(), { status, code, message, requestId: 'w2-request' });
  }
  mockFetch([failure(404, 'NOT_FOUND')]);
  await assert.rejects(materials.apiGetLiveMaterialAuthSessionStatus(sessionId), { status: 404, message: '测试反馈' });
});

test('创建明确被配置拦截后再开启，首次成功显示新扫码提示并使用新的请求编号', async () => {
  for (const [status, code] of [
    [409, 'MATERIAL_AUTH_DISABLED'], [409, 'MATERIAL_AUTH_UNAVAILABLE'], [404, 'NOT_FOUND'],
  ]) {
    const owner = 'owner-enable-' + code;
    const calls = mockFetch([failure(status, code), authSession]);
    await assert.rejects(openMaterialAuthSession(owner), { status, code });
    const opened = await openMaterialAuthSession(owner);
    assert.equal(opened.resumed, false);
    assert.equal(opened.session.launchUrl, authSession.launchUrl);
    assert.notEqual(JSON.parse(calls[0].options.body).requestId, JSON.parse(calls[1].options.body).requestId);
  }
});

test('地址变化后关闭再开只查原会话，确认时若已核验、核验中或结果未知均不新建', async () => {
  for (const state of ['completed', 'verifying', 'unknown', 'pending']) {
    const owner = 'changed-' + state;
    const changed = { ...authSession, originChanged: true };
    const current = { ...authSession, state, launchUrl: undefined, groupId, originChanged: state !== 'pending' };
    const calls = mockFetch([authSession, changed, current]);
    await openMaterialAuthSession(owner);
    const reopened = await openMaterialAuthSession(owner);
    assert.equal(reopened.session.originChanged, true);
    assert.equal(reopened.session.launchUrl, authSession.launchUrl);
    const checked = await openMaterialAuthSession(owner, { replaceSessionId: sessionId });
    assert.equal(checked.session.state, state);
    assert.equal(checked.session.originChanged, false);
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['POST', authPath], ['GET', authPath + '/' + sessionId], ['GET', authPath + '/' + sessionId],
    ]);
  }
});

test('手动换码在原会话复核期间关闭不会创建新会话，原编号仍可恢复', async () => {
  const owner = 'changed-abort';
  const controller = new AbortController();
  const result = deferred();
  const calls = mockFetch([authSession, () => result.promise, authSession]);
  await openMaterialAuthSession(owner);
  const pending = openMaterialAuthSession(owner, { replaceSessionId: sessionId, signal: controller.signal });
  controller.abort();
  result.resolve(Response.json({ ...authSession, originChanged: true }));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal((await openMaterialAuthSession(owner)).session.sessionId, sessionId);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['POST', 'GET', 'GET']);
});

test('换码时配置刚关闭保留原会话，换码响应丢失以新 requestId 原样恢复', async () => {
  const owner = 'changed-recovery';
  const old = { ...authSession, launchUrl: undefined, originChanged: true };
  const next = { ...authSession, sessionId: localId(60), launchUrl: undefined };
  const calls = mockFetch([
    old, old, failure(409, 'MATERIAL_AUTH_DISABLED'), old, old, () => { throw new TypeError('断网'); }, next,
  ]);
  await openMaterialAuthSession(owner);
  await assert.rejects(openMaterialAuthSession(owner, { replaceSessionId: sessionId }), /暂未开启/);
  assert.equal((await openMaterialAuthSession(owner)).session.sessionId, sessionId);
  await assert.rejects(openMaterialAuthSession(owner, { replaceSessionId: sessionId }), /断网/);
  assert.equal((await openMaterialAuthSession(owner)).session.sessionId, next.sessionId);
  assert.deepEqual(calls.map(call => call.options.method ?? 'GET'), ['POST', 'GET', 'POST', 'GET', 'GET', 'POST', 'POST']);
  assert.notEqual(calls[0].options.body, calls[5].options.body);
  assert.equal(calls[5].options.body, calls[6].options.body);
});

test('组与素材列表、详情、更新、同步和本地删除使用 revision 与各自游标', async () => {
  const calls = mockFetch([
    { items: [group], nextCursor: 'opaque+/=' }, { items: [{ ...group, groupId: nextGroupId }], nextCursor: null },
    group, { ...group, name: '新名称', revision: 4 },
    { group, syncedCount: 2, nextCursor: '2' }, { group, syncedCount: 1, nextCursor: null },
    { items: [material], nextCursor: 'next' }, { items: [], nextCursor: null },
    material, material, { material: { ...material, state: 'deleted' } }, { group: { ...group, state: 'deleted' } },
  ]);
  assert.equal((await materials.apiListMaterialGroups({ type: 'aigc' })).length, 2);
  await materials.apiGetLiveMaterialGroup(groupId);
  await materials.apiUpdateLiveMaterialGroup(groupId, { revision: 3, name: '新名称' });
  await materials.apiSyncLiveMaterialGroup(groupId);
  assert.deepEqual(await materials.apiListLiveMaterialAssets(groupId), [material]);
  await materials.apiGetLiveMaterialAsset(materialId);
  await materials.apiRefreshLiveMaterialAsset(materialId);
  await materials.apiDeleteLiveMaterialAsset(materialId, { revision: 4 });
  await materials.apiDeleteLiveMaterialGroup(groupId, { revision: 4 });
  const groupUrl = groupPath + '/' + groupId;
  verifyCalls(calls, [
    ['GET', groupPath + '?type=aigc'], ['GET', groupPath + '?type=aigc&cursor=opaque%2B%2F%3D'],
    ['GET', groupUrl], ['PATCH', groupUrl, { revision: 3, name: '新名称' }],
    ['POST', groupUrl + '/sync', {}], ['POST', groupUrl + '/sync', { cursor: '2' }],
    ['GET', groupUrl + '/materials'], ['GET', groupUrl + '/materials?cursor=next'],
    ['GET', itemPath], ['POST', itemPath + '/refresh', {}],
    ['POST', itemPath + '/delete', { requestId: JSON.parse(calls[10].options.body).requestId, revision: 4, scope: 'local' }],
    ['POST', groupUrl + '/delete', { requestId: JSON.parse(calls[11].options.body).requestId, revision: 4, scope: 'local' }],
  ]);
});

test('素材分页、详情、修改与同步统一映射裸码，保留公开原因和请求标识', async () => {
  for (const [read, status, code, message, expected] of [
    [() => materials.apiListMaterialGroups(), 400, 'BODY_INVALID', 'BODY_INVALID', '请求内容无效，请检查输入后重试'],
    [() => materials.apiListLiveMaterialAssets(groupId), 409, 'MATERIAL_BUSY', undefined, '素材正在处理中，请稍后再试'],
    [() => materials.apiGetLiveMaterialGroup(groupId), 409, 'MATERIAL_BUSY', 'MATERIAL_BUSY', '素材正在处理中，请稍后再试'],
    [() => materials.apiUpdateLiveMaterialGroup(groupId, { name: '新名称', revision: 3 }),
      409, 'REVISION_CONFLICT', 'REVISION_CONFLICT', '素材信息已变化，请刷新后再试'],
    [() => materials.apiSyncLiveMaterialGroup(groupId), 409, 'MATERIAL_BUSY', 'MATERIAL_BUSY', '素材正在处理中，请稍后再试'],
    [() => materials.apiGetLiveMaterialGroup(groupId), 409, 'MATERIAL_BUSY', '该组正在同步', '该组正在同步'],
  ]) {
    const calls = mockFetch([() => Response.json({ error: { code, message, requestId: 'material-read' } }, { status })]);
    await assert.rejects(read(), { status, code, message: expected, requestId: 'material-read' });
    assert.equal(calls.length, 1);
  }
});

test('四类认证素材操作读回公开失败原因，缺说明和待确认不显示错误码', async () => {
  for (const kind of ['create_group', 'register_material', 'delete_group_upstream', 'delete_material_upstream']) {
    const failed = { ...operation, kind, state: 'failed', resultLocalId: null, errorCode: 'UPSTREAM_REJECTED', errorMessage: '该操作暂不可用' };
    const calls = mockFetch([failed]);
    const view = await materials.apiGetLiveMaterialOperation(operationId);
    assert.equal(view.errorMessage, failed.errorMessage);
    await assert.rejects(materials.waitForLiveMaterialOperation(view), {
      message: failed.errorMessage, code: failed.errorCode, operationState: 'failed', operationId,
    });
    assert.equal(calls.length, 1);
    await assert.rejects(materials.waitForLiveMaterialOperation({ ...view, errorMessage: null }), { message: '服务商拒绝了本次操作，请检查账号配置和素材' });
  }
  const unknown = { ...operation, state: 'unknown', resultLocalId: null, errorMessage: '过期说明' };
  mockFetch([unknown, unknown, { ...operation, errorMessage: '过期说明' }]);
  const current = await materials.apiGetLiveMaterialOperation(operationId);
  assert.equal(current.errorMessage, null);
  await assert.rejects(materials.waitForLiveMaterialOperation(current), { message: '素材操作结果尚未确认，请核对原操作' });
  assert.equal((await materials.apiGetLiveMaterialOperation(operationId)).errorMessage, null);
  mockFetch([() => Response.json({ error: { code: 'MATERIAL_BUSY', message: 'MATERIAL_BUSY' } }, { status: 409 }),
    failure(409, 'MATERIAL_BUSY')]);
  await assert.rejects(materials.apiDeleteLiveMaterialGroup(groupId, { revision: 4 }), { code: 'MATERIAL_BUSY', message: '素材正在处理中，请稍后再试' });
  await assert.rejects(materials.apiDeleteLiveMaterialAsset(materialId, { revision: 4 }), { code: 'MATERIAL_BUSY', message: '测试反馈' });
});

test('素材列表、选择和导入回执优先显示公开说明，缺失时按失败或拒绝状态提示', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Card } = await server.ssrLoadModule('/src/components/assets/SeedanceAssetCard.jsx');
  for (const [state, errorMessage, expected, errorCode = 'UPSTREAM_REJECTED'] of [
    ['failed', null, 'OneLinkAI 请求过于频繁，请稍后重试', 'UPSTREAM_RATE_LIMITED'],
    ['rejected', 'UPSTREAM_RATE_LIMITED', 'OneLinkAI 请求过于频繁，请稍后重试', 'UPSTREAM_RATE_LIMITED'],
    ['rejected', '素材无效，请更换', '素材无效，请更换', 'UPSTREAM_RATE_LIMITED'],
    ['failed', '画面模糊，请重新上传', '画面模糊，请重新上传'],
    ['failed', null, '素材处理失败，请重新上传'],
    ['rejected', '', '素材审核未通过，请更换清晰合规素材'],
    ['rejected', '请更换照片', '请更换照片'],
  ]) {
    mockFetch([{ items: [{ ...material, state, errorCode, errorMessage }], nextCursor: null }]);
    const [view] = await materials.apiListLiveMaterialAssets(groupId);
    assert.equal(assetPickerMaterialReason(view, null, group), expected);
    assert.equal(materialImportReceipt(view).message, expected);
    const card = renderToStaticMarkup(createElement(Card, { asset: toSeedanceMaterialCard(view) }));
    assert.ok(card.includes('title="' + expected + '"') && card.includes('>' + expected + '<'));
    assert.ok(!card.includes(errorCode));
  }
  mockFetch([{ ...material, state: 'unknown', errorMessage: '过期说明' }, material]);
  assert.equal((await materials.apiGetLiveMaterialAsset(materialId)).errorMessage, null);
  assert.equal((await materials.apiRefreshLiveMaterialAsset(materialId)).errorMessage, null);
  mockFetch([{ ...material, state: 'failed', errorCode: 'UPSTREAM_REJECTED', errorMessage: 'UPSTREAM_REJECTED' }]);
  assert.equal(materialImportReceipt(await materials.apiGetLiveMaterialAsset(materialId)).message, '素材处理失败，请重新上传');
});

test('未知 AIGC 组操作原地核对，新的 B 名称可独立创建', async () => {
  const unknown = { ...operation, state: 'unknown', resultLocalId: null, errorCode: 'UPSTREAM_RESULT_UNKNOWN' };
  const created = { ...group, groupId: nextGroupId, name: 'B' };
  const calls = mockFetch([
    () => Response.json({ operation: unknown }, { status: 202 }), unknown,
    { group: created, operation: { ...operation, operationId: nextOperationId, resultLocalId: nextGroupId } },
    unknown,
  ]);
  await assert.rejects(materials.createReadyAigcMaterialGroup('A'), { operationId, operationState: 'unknown' });
  assert.equal((await materials.createReadyAigcMaterialGroup('B')).groupId, nextGroupId);
  await assert.rejects(materials.createReadyAigcMaterialGroup('A'), { operationId, operationState: 'unknown' });
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', groupPath], ['GET', '/api/v1/materials/operations/' + operationId],
    ['POST', groupPath], ['GET', '/api/v1/materials/operations/' + operationId],
  ]);
  assert.notEqual(JSON.parse(calls[0].options.body).requestId, JSON.parse(calls[2].options.body).requestId);
});

test('COS 完成后登记，丢失响应沿同一次登记重读，已知 unknown 只查原操作', async () => {
  request.setAuthSession(identity);
  const register = { ...operation, kind: 'register_material', state: 'unknown', resultLocalId: null };
  const file = new File([new Uint8Array([1, 2, 3])], material.name, { type: 'image/png' });
  const retryFile = new File([new Uint8Array([1, 2, 3])], material.name, { type: 'image/png' });
  const putUrl = 'https://private-cos.invalid/temporary-upload';
  const calls = mockFetch([
    { assetId, uploadUrl: putUrl, uploadHeaders: { 'x-test': 'authorized' } },
    () => new Response(null), { assetId, status: 'ready' },
    () => { throw new TypeError('登记响应丢失'); }, () => Response.json({ operation: register }, { status: 202 }), register,
    { ...register, state: 'succeeded', resultLocalId: materialId }, material,
  ]);
  try {
    await assert.rejects(materials.apiUploadLiveMaterialAsset(groupId, file), /响应丢失/);
    await assert.rejects(materials.apiUploadLiveMaterialAsset(groupId, retryFile), { operationState: 'unknown' });
    assert.deepEqual(await materials.apiUploadLiveMaterialAsset(groupId, retryFile), material);
    assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
      ['POST', '/api/v1/assets/uploads'], ['PUT', putUrl], ['POST', '/api/v1/assets/' + assetId + '/complete'],
      ['POST', groupPath + '/' + groupId + '/materials'], ['POST', groupPath + '/' + groupId + '/materials'],
      ['GET', '/api/v1/materials/operations/' + operationId], ['GET', '/api/v1/materials/operations/' + operationId],
      ['GET', itemPath],
    ]);
    assert.equal(calls[1].options.credentials, 'omit');
    assert.equal(calls[3].options.body, calls[4].options.body);
    assert.deepEqual(Object.keys(JSON.parse(calls[3].options.body)).sort(), ['assetId', 'name', 'requestId']);
  } finally {
    request.clearAuthSession();
  }
});

test('素材组接口拒绝缺失、越界或格式错误的封面，不把错误交给面板或签名接口', async () => {
  const cover = { materialId, assetType: 'image' };
  for (const fields of [
    { coverMaterials: undefined }, { coverMaterials: {} }, { coverMaterials: [null] },
    { state: 'creating', coverMaterials: [cover] },
    { coverMaterials: [{ ...cover, materialId: 'not-a-local-id' }] },
    { coverMaterials: [cover, { ...cover, assetType: 'audio' }] },
  ]) {
    const calls = mockFetch([{ items: [{ ...group, ...fields }], nextCursor: null }]);
    await assert.rejects(materials.apiListMaterialGroups(), { message: '素材组响应格式无效' });
    verifyCalls(calls, [['GET', groupPath]]);
  }
});

async function libraryPanel(t) {
  let refresh, changeTab, confirmDelete, rename;
  const cards = [], notices = [];
  const panel = await hookFixture('../../src/components/assets/SeedanceAssetLibraryPanel.jsx', 'SeedanceAssetLibraryPanel', {
    ...materials, toSeedanceMaterialCard, showGlobalToast: (...args) => notices.push(args),
    setTimeout: fn => { refresh = fn; }, clearTimeout: () => {},
    Tabs: 'tabs', DotsLoading: 'loading', CreateCard: 'create', AddVirtualGroupCard: 'add',
    AssetFolderGrid: 'grid', SeedanceFolderCard: 'folder', ConfirmDialog: 'confirm', AssetsProjectRenameModal: 'rename',
    AssetPickerModal: 'picker', CreationLiveMaterialModal: 'modal', SeedanceResolutionDialog: 'resolution',
    SeedanceAssetPreviewModal: 'preview',
    element(type, props) {
      if (type === 'folder') cards.push(props);
      if (type === 'tabs') changeTab = props.onChange;
      if (type === 'confirm') confirmDelete = props.onConfirm;
      if (type === 'rename') rename = props;
    },
  });
  t.after(() => panel.unmount());
  function render(tab) {
    if (tab) changeTab(tab);
    cards.length = 0;
    panel.render({});
    return [...cards];
  }
  render();
  return { refresh, render, notices, confirmDelete: () => confirmDelete(), get rename() { return rename; } };
}

test('50 组先显示真实数量，3 页合并签名一次，单条预览不可用只影响该封面', async t => {
  const groups = Array.from({ length: 50 }, (_, i) => ({
    ...group, type: 'real', groupId: localId(100 + i), name: '真人' + i, materialCount: i + 3,
    coverMaterials: [{ materialId: localId(300 + i), assetType: 'image' }],
  }));
  const ids = groups.map(item => item.coverMaterials[0].materialId);
  const signing = deferred();
  const calls = mockFetch([
    { items: groups.slice(0, 20), nextCursor: '20' }, { items: groups.slice(20, 40), nextCursor: '40' },
    { items: groups.slice(40), nextCursor: null }, () => signing.promise,
  ]);
  const panel = await libraryPanel(t);
  const loading = panel.refresh();
  await flush();
  const initial = panel.render();
  assert.deepEqual(initial.map(card => [card.id, card.count]), groups.map(item => [item.groupId, item.materialCount]));
  assert.ok(initial.every(card => !card.images.length));
  signing.resolve(Response.json({ assets: [], materials: ids.map((materialId, i) => i === 11
    ? { materialId, available: true, previewUnavailable: true }
    : { materialId, available: true, previewUnavailable: false, thumbnailUrl: '/thumb/' + i, originalUrl: '/original/' + i }) }));
  await loading;
  verifyCalls(calls, [
    ['GET', groupPath], ['GET', groupPath + '?cursor=20'], ['GET', groupPath + '?cursor=40'],
    ['POST', resolvePath, { assetIds: [], materialIds: ids }],
  ]);
  const signed = panel.render();
  assert.deepEqual(signed.map(card => card.count), groups.map(item => item.materialCount));
  assert.deepEqual(signed.map(card => card.images[0].url), groups.map((_, i) => i === 11 ? undefined : '/thumb/' + i));
  assert.deepEqual(signed[11].images, [{ type: 'text', label: '封面加载失败' }]);
  assert.deepEqual(panel.notices, []);
});

test('整批签名失败仍显示两类素材组，空封面和未就绪组不补拉、不伪造数量', async t => {
  const groups = [
    { ...group, type: 'real', materialCount: 9, coverMaterials: [{ materialId, assetType: 'image' }] },
    { ...group, groupId: nextGroupId, materialCount: 4, coverMaterials: [{ materialId: localId(61), assetType: 'video' }] },
    { ...group, groupId: localId(62), state: 'creating', materialCount: 2, coverMaterials: [] },
    { ...group, groupId: localId(63), materialCount: 7, coverMaterials: [] },
  ];
  const calls = mockFetch([{ items: groups, nextCursor: null }, failure(503, 'UNAVAILABLE')]);
  const panel = await libraryPanel(t);
  await panel.refresh();
  const cards = [...panel.render(), ...panel.render('virtual')];
  assert.deepEqual(cards.map(card => [card.id, card.count]), groups.map(item => [item.groupId, item.materialCount]));
  const placeholder = { type: 'text', label: '封面加载失败' };
  assert.deepEqual(cards.map(card => card.images), [[placeholder], [placeholder], [], []]);
  verifyCalls(calls, [['GET', groupPath], ['POST', resolvePath, { assetIds: [], materialIds: [materialId, localId(61)] }]]);
});

test('封面保留组内顺序，视频只取海报，迟到的签名不恢复已删除的组', async t => {
  const coverMaterials = [{ materialId, assetType: 'video' }, { materialId: localId(60), assetType: 'image' }];
  const first = { ...group, type: 'real', materialCount: 6, coverMaterials };
  const second = { ...first, groupId: nextGroupId, coverMaterials: [{ materialId: localId(61), assetType: 'image' }] };
  const signing = deferred();
  const calls = mockFetch([{ items: [first, second], nextCursor: null }, () => signing.promise,
    { group: { ...second, state: 'deleted', coverMaterials: [] } }]);
  const panel = await libraryPanel(t);
  const loading = panel.refresh();
  await flush();
  panel.render()[1].onDelete();
  panel.render();
  await panel.confirmDelete();
  signing.resolve(Response.json({ assets: [], materials: [
    { materialId, available: true, previewUnavailable: false, originalUrl: '/movie', posterUrl: '/poster' },
    { materialId: localId(60), available: false },
    { materialId: localId(61), available: true, previewUnavailable: false, originalUrl: '/deleted' },
  ] }));
  await loading;
  const cards = panel.render();
  assert.deepEqual(cards.map(card => card.id), [first.groupId]);
  assert.equal(cards[0].images[0].posterUrl, '/poster');
  assert.deepEqual(cards[0].images[1], { type: 'text', label: '封面加载失败' });
  assert.equal(calls.length, 3);
});

test('签名期间重命名更新封面编号，旧签名只映射送签时的封面并保留新组信息', async t => {
  const original = { ...group, type: 'real', coverMaterials: [{ materialId, assetType: 'image' }] };
  const renamed = { ...original, name: '新名称', revision: 4, coverMaterials: [{ materialId: localId(61), assetType: 'image' }] };
  const signing = deferred();
  const calls = mockFetch([{ items: [original], nextCursor: null }, () => signing.promise, renamed]);
  const panel = await libraryPanel(t);
  const loading = panel.refresh();
  await flush();
  panel.render()[0].onEdit();
  panel.render();
  panel.rename.onChange(renamed.name);
  panel.render();
  await panel.rename.onConfirm();
  signing.resolve(Response.json({ assets: [], materials: [
    { materialId, available: true, previewUnavailable: false, thumbnailUrl: '/original-cover' },
  ] }));
  await loading;
  const [card] = panel.render();
  assert.equal(card.name, renamed.name);
  assert.equal(card.revision, renamed.revision);
  assert.deepEqual(card.coverMaterials, renamed.coverMaterials);
  assert.deepEqual(card.images.map(image => [image.materialId, image.url]), [[materialId, '/original-cover']]);
  verifyCalls(calls, [
    ['GET', groupPath], ['POST', resolvePath, { assetIds: [], materialIds: [materialId] }],
    ['PATCH', groupPath + '/' + groupId, { revision: original.revision, name: renamed.name }],
  ]);
});

test('认证封面跨组按 200 条签名，重复编号去重', async () => {
  const ids = Array.from({ length: 201 }, (_, i) => localId(500 + i));
  const calls = mockFetch([ids.slice(0, 200), ids.slice(200)].map(batch => ({
    assets: [], materials: batch.map(materialId => ({ materialId, available: false })),
  })));
  const result = await materials.apiResolveLiveMaterialPreviews([...ids, ids[0]]);
  assert.equal(result.size, 201);
  assert.deepEqual(calls.map(call => JSON.parse(call.options.body).materialIds), [ids.slice(0, 200), ids.slice(200)]);
});

test('签发只用 materialId，只有旧供应商引用时零请求，远端素材无本地图片仍可选', async () => {
  const remoteId = localId(32);
  const remote = { materialId: remoteId, available: true, previewUnavailable: true };
  const originalUrl = 'https://private-cos.invalid/original?signature=mock';
  const calls = mockFetch([
    { assets: [], materials: [{ materialId, available: true, previewUnavailable: false, originalUrl }] },
    { assets: [], materials: [remote] },
  ]);
  assert.equal(await materials.resolveLiveMaterialReference('asset://legacy'), null);
  assert.equal(await materials.resolveLiveMaterialReference('asset://legacy', { materialId }), originalUrl);
  const [read] = await materials.apiAddLiveMaterialPreviews([{ ...material, materialId: remoteId, sourceAssetId: null }]);
  assert.equal(read.preview.available, true);
  assert.equal(read.preview.previewUnavailable, true);
  const reference = toSeedanceReference(toSeedanceMaterialCard(read));
  assert.equal(reference.materialId, remoteId);
  assert.equal(reference.assetType, 'image');
  assert.equal(reference.assetId, undefined);
  assert.equal(reference.url, undefined);
  verifyCalls(calls, [
    ['POST', resolvePath, { assetIds: [], materialIds: [materialId] }],
    ['POST', resolvePath, { assetIds: [], materialIds: [remoteId] }],
  ]);
});

test('签发与列表异常直接反馈，旧结构不降级为成功空列表', async () => {
  const calls = mockFetch([{ list: [] }, { assets: [], materials: [{ id: materialId, available: true }] }]);
  await assert.rejects(materials.apiListMaterialGroups(), /列表响应格式无效/);
  await assert.rejects(materials.apiResolveLiveMaterialPreviews([materialId]), /预览响应格式无效/);
  assert.equal(calls.length, 2);
});

test('W6a 主体读取并绑定已审核 AIGC 图片，解绑只提交主体字段', async () => {
  const projectId = localId(50), subjectId = localId(51);
  const subjectPath = `/api/v1/drama-subjects/${subjectId}`;
  const current = { id: subjectId, kind: 'character', materialId, revision: 2 };
  const calls = mockFetch([{ items: [group], nextCursor: null }, material,
    material, { ...current, revision: 3 }, { ...current, materialId: null, revision: 4 }]);
  assert.deepEqual(await materials.apiListLiveMaterialGroups({ includeAigc: true }), [{ id: groupId, name: group.name, type: 'aigc' }]);
  assert.deepEqual(await materials.apiListLiveMaterialSubjectBindings([current]), [{ subjectId, materialId, status: 'approved' }]);
  await materials.apiBindSubjectFinalAsset(projectId, subjectId, { baseRevision: 2, materialId });
  await materials.apiBindSubjectFinalAsset(projectId, subjectId, { baseRevision: 3, materialId: null });
  verifyCalls(calls, [
    ['GET', groupPath],
    ['GET', itemPath],
    ['GET', itemPath],
    ['PATCH', subjectPath, { baseRevision: 2, materialId }],
    ['PATCH', subjectPath, { baseRevision: 3, materialId: null }],
  ]);
});

test('角色定稿用现有资产登记，按间隔刷新原素材并校验原图身份', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const processing = { ...material, state: 'processing', pollAfterMs: 4000 };
  const register = { ...operation, kind: 'register_material', resultLocalId: materialId };
  const calls = mockFetch([{ material: processing, operation: register }, { ...processing, pollAfterMs: 4100 }, material]);
  const registration = await materials.apiUploadLiveMaterialAsset(groupId, undefined, { sourceAssetId: assetId });
  assert.equal(registration.state, 'processing');
  const review = materials.waitForLiveMaterialReview(registration, { groupId, sourceAssetId: assetId });
  t.mock.timers.tick(3999);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  t.mock.timers.tick(4099);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 2);
  t.mock.timers.tick(1);
  assert.deepEqual(await review, material);
  const requestId = JSON.parse(calls[0].options.body).requestId;
  assert.match(requestId, /^[\da-f-]{36}$/);
  verifyCalls(calls, [
    ['POST', `${groupPath}/${groupId}/materials`, { requestId, assetId }],
    ['POST', `${itemPath}/refresh`, {}],
    ['POST', `${itemPath}/refresh`, {}],
  ]);

  const controller = new AbortController();
  const waiting = materials.waitForLiveMaterialReview({ ...processing, pollAfterMs: 4000 }, {
    groupId, sourceAssetId: assetId, signal: controller.signal,
  });
  controller.abort();
  await assert.rejects(waiting, { name: 'AbortError' });
  await assert.rejects(materials.waitForLiveMaterialReview(material, {
    groupId, sourceAssetId: localId(52),
  }), /原定稿图不符/);
  assert.equal(calls.length, 3);
});

test('素材登记接受尺寸和宽高比边界以及浏览器不能解码的合法声明 MOV', async () => {
  const file = new File([new Uint8Array([1])], 'mio.png', { type: 'image/png' });
  const originalImage = globalThis.Image;
  try {
    for (const [width, height] of [[300, 300], [6000, 6000], [400, 1000], [1000, 400]]) {
      globalThis.Image = class {
        naturalWidth = width;
        naturalHeight = height;
        set src(_value) { queueMicrotask(() => this.onload()); }
      };
      assert.deepEqual(await validateSeedanceUpload(file), { type: 'image' });
    }
    assert.deepEqual(await validateSeedanceUpload(new File(['test'], 'media.mov', { type: 'video/quicktime' })), { type: 'video' });
  } finally {
    globalThis.Image = originalImage;
  }
});

test('分镜手动参考不接受认证素材，已绑定的主体引用进入原生模式校验', async () => {
  const storyboard = await readFile(new URL('../src/components/storyboard/GenerateVideoPanel.jsx', import.meta.url), 'utf8');
  const references = [{ materialId }];
  const messages = [];
  const verify = async (source, startMarker, endMarker, method, bindings) => {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1);
    const snippet = source.slice(start, source.indexOf(endMarker, start));
    const handler = new Function(...Object.keys(bindings), snippet + '\nreturn true;\n}; return ' + method)(...Object.values(bindings));
    return handler();
  };
  const runGuard = (refSubjects, refVideos) => verify(storyboard, '  async function handleGenerate() {', '    if (!routeResult.ok)', 'handleGenerate', {
    loading: false, audioCheck: { current: null }, canGenerate: true, isFrameReference: false, routeImages: refSubjects,
    routeVideos: refVideos, refImages: [], onShowToast: (message, level) => messages.push([message, level]),
  });
  assert.equal(await runGuard([], references), undefined);
  assert.deepEqual(messages, [['请从分镜主体引用使用已认证的素材。', 'warning']]);
  assert.equal(await runGuard(references, []), true);
  assert.equal(messages.length, 1);
});

async function authDialog(owner) {
  const dialog = await readFile(new URL('../src/components/creation/CreationLiveMaterialModal.jsx', import.meta.url), 'utf8');
  const start = dialog.indexOf('  async function showAuthSession');
  const finish = dialog.indexOf('  const handleDismissAuthError', start);
  const waiting = [];
  const messages = [];
  const states = [];
  const authScope = { current: null };
  const handlers = {
    ...materials, authScope, openMaterialAuthSession, forgetMaterialAuthSession,
    getAuthSessionUserId: () => owner, setQrState: value => states.push(value),
    setAuthError: value => messages.push(value),
    setReplaceSessionId: () => {},
    setPendingGroupName: () => { throw new Error('删除组不能进入成功状态'); },
    stopAuth: () => { authScope.current.controller.abort(); authScope.current = null; },
    setTimeout: (fn, delay) => waiting.push({ fn, delay }), clearTimeout: () => {},
  };
  const bind = new Function(...Object.keys(handlers), 'replaceSessionId', dialog.slice(start, finish)
    + '\nreturn { open: handleAddNew, confirm: handleReplaceSession };');
  return { ...bind(...Object.values(handlers), sessionId), waiting, messages, states, authScope };
}

async function openQrDialog(owner) {
  let start, recheck;
  const dialog = await hookFixture('../../src/components/creation/CreationLiveMaterialModal.jsx', 'CreationLiveMaterialModal', {
    ...materials, openMaterialAuthSession, forgetMaterialAuthSession, getAuthSessionUserId: () => owner,
    element: createElement, createPortal: node => node, document: {}, QRCodeSVG: () => null,
    ConfirmDialog: ({ description }) => description,
    Button: ({ 'aria-label': label, onClick, children }) => {
      if (label === '重新核对原认证会话') recheck = onClick;
      return createElement('button', { 'aria-label': label }, children);
    },
    setTimeout: (fn, delay) => { if (delay === 0) start = fn; }, clearTimeout: () => {},
  });
  const render = () => renderToStaticMarkup(dialog.render({ open: true, qrOnly: true }));
  render();
  await start();
  return { render, recheck: async () => { recheck(); await flush(); }, close: dialog.unmount };
}

test('认证失败沿用确认框，有说明显示原文，无说明回退中文提示', async () => {
  for (const errorMessage of ['请前往 API Key 编辑页面，设置只用供应商', null]) {
    const failed = { ...authSession, state: 'failed', launchUrl: undefined, errorCode: 'UPSTREAM_REJECTED', errorMessage };
    mockFetch([() => Response.json(failed, { status: 202 })]);
    const dialog = await openQrDialog('failed-dialog');
    const html = dialog.render();
    assert.ok(html.includes(errorMessage || '真人认证失败，请重新录入。'));
    assert.doesNotMatch(html, /UPSTREAM_REJECTED|重新核对原认证会话/);
    dialog.close();
  }
});

test('unknown 原位展示原因，复核反馈优先，关闭再开只读原会话', async () => {
  const owner = 'unknown-dialog';
  const unknown = {
    ...authSession, state: 'unknown', launchUrl: undefined, errorCode: 'UPSTREAM_REJECTED', errorMessage: '供应商暂时无法确认',
  };
  const calls = mockFetch([() => Response.json(unknown, { status: 202 }), failure(409, 'AUTH_RECOVERY_UNAVAILABLE'), unknown]);
  const dialog = await openQrDialog(owner);
  const html = dialog.render();
  assert.match(html, /供应商暂时无法确认/);
  assert.match(html, /重新核对原认证会话/);
  assert.doesNotMatch(html, /UPSTREAM_REJECTED|重新录入/);
  await dialog.recheck();
  const refreshed = dialog.render();
  assert.match(refreshed, /本次远端结果待核对，请联系管理员查看原认证会话。/);
  assert.doesNotMatch(refreshed, /供应商暂时无法确认|AUTH_RECOVERY_UNAVAILABLE/);
  dialog.close();
  assert.equal((await openMaterialAuthSession(owner)).resumed, true);
  assert.deepEqual(calls.map(({ url, options }) => [options.method ?? 'GET', url]), [
    ['POST', authPath], ['POST', authPath + '/' + sessionId + '/refresh'], ['GET', authPath + '/' + sessionId],
  ]);
});

test('认证接口只有错误码时显示中文，复核有上游说明时保留原文', async () => {
  const code = 'UPSTREAM_REJECTED';
  const rejection = message => () => Response.json({ error: { code, message } }, { status: 503 });
  mockFetch([rejection(code)]);
  const failed = await openQrDialog('rejected-dialog');
  assert.match(failed.render(), /暂时无法读取认证会话，请稍后重试。/);
  failed.close();

  mockFetch([{ ...authSession, state: 'unknown', errorCode: code }, rejection(code), rejection('认证结果暂不可用')]);
  const dialog = await openQrDialog('refresh-dialog');
  assert.doesNotMatch(dialog.render(), /UPSTREAM_REJECTED/);
  await dialog.recheck();
  assert.match(dialog.render(), /暂时无法核对，请稍后重试。/);
  await dialog.recheck();
  assert.match(dialog.render(), /认证结果暂不可用/);
  dialog.close();
});

test('真人认证弹窗换址后，旧会话即使无可用二维码也只在用户确认后新建一次', async () => {
  const owner = 'changed-dialog';
  const { open, confirm, waiting, states } = await authDialog(owner);
  const relocated = { ...authSession, originChanged: true, launchUrl: undefined };
  const newId = localId(61);
  const updated = { ...authSession, sessionId: newId, launchUrl: 'https://new.invalid' + authPath + '/' + newId + '/launch' };
  const calls = mockFetch([authSession, relocated, relocated, updated, updated]);
  await open();
  waiting[0].fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(states.at(-1).session.originChanged, true);
  assert.equal(calls.length, 2);
  await Promise.all([confirm(), confirm()]);
  assert.equal(states.at(-1).session.launchUrl, updated.launchUrl);
  assert.equal((await openMaterialAuthSession(owner)).session.sessionId, newId);
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', authPath], ['GET', authPath + '/' + sessionId], ['GET', authPath + '/' + sessionId],
    ['POST', authPath], ['GET', authPath + '/' + newId],
  ]);
  assert.notEqual(JSON.parse(calls[0].options.body).requestId, JSON.parse(calls[3].options.body).requestId);
});

test('真人认证弹窗用三秒读取，已完成组被明确删除后才允许下次新建', async () => {
  const { open, waiting, states, authScope, messages } = await authDialog('auth-owner-deleted');
  const calls = mockFetch([
    authSession,
    { sessionId, state: 'completed', groupId, pollAfterMs: 0, errorCode: null, expiresAt: authSession.expiresAt },
    failure(404, 'MATERIAL_NOT_FOUND'),
    authSession,
  ]);
  await open();
  assert.equal(states.at(-1).session.launchUrl, authSession.launchUrl);
  assert.equal(waiting[0].delay, 3000);
  waiting[0].fn();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(authScope.current, null);
  assert.match(messages.at(-1), /素材组已不存在/);
  await open();
  assert.deepEqual(calls.map(call => [call.options.method ?? 'GET', call.url]), [
    ['POST', authPath], ['GET', authPath + '/' + sessionId], ['GET', groupPath + '/' + groupId], ['POST', authPath],
  ]);
  assert.notEqual(JSON.parse(calls[0].options.body).requestId, JSON.parse(calls[3].options.body).requestId);
});

for (const panel of ['library', 'dialog']) {
  test('素材组同步出错仍保留本地已登记的行 ' + panel, async () => {
    const library = panel === 'library';
    const path = library ? '../src/components/assets/SeedanceAssetLibraryPanel.jsx' : '../src/components/creation/CreationLiveMaterialModal.jsx';
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    const start = source.indexOf(library ? '  const handleOpenFolder = async' : '  async function handleGroupClick');
    const finish = source.indexOf(library ? '  const handleBackToFolders' : '  const handleGroupSaveName', start);
    let local = [], opened, notified;
    const readState = { current: null };
    const bindings = {
      ...materials, toSeedanceMaterialCard,
      uploadPending: { current: false }, mutationPending: { current: false },
      folderRequest: readState, groupRead: readState,
      setFolderReadError: error => assert.equal(error, ''),
      stopGroupReads: () => {}, setUploading: () => {}, setFolderAssetsLoading: () => {},
      setView: () => {}, setLoading: () => {}, startReviewPolling: () => {},
      setActiveFolder: value => { opened = value; }, setActiveGroup: value => { opened = value; },
      setFolderAssets: value => { local = value; },
      setAssetsMap: updater => { local = updater({})[groupId]; },
      showToast: value => { notified = value; }, report: error => { notified = error.message; },
    };
    const openGroup = new Function(...Object.keys(bindings), source.slice(start, finish) + '\nreturn ' + (library ? 'handleOpenFolder' : 'handleGroupClick'))(
      ...Object.values(bindings),
    );
    const calls = mockFetch([
      group, { items: [material], nextCursor: null },
      { assets: [], materials: [{ materialId, available: true, previewUnavailable: false, originalUrl: 'https://preview.invalid/portrait' }] },
      failure(503, 'MATERIAL_UNAVAILABLE'),
    ]);
    await openGroup({ ...group, id: groupId });
    assert.equal(opened.groupId, groupId);
    assert.equal(local[0].materialId, materialId);
    assert.equal(notified, '测试反馈');
    assert.deepEqual(calls.map(call => call.url), [groupPath + '/' + groupId, groupPath + '/' + groupId + '/materials', resolvePath, groupPath + '/' + groupId + '/sync']);
  });
}

test('认证视频列表不下载原片抽帧，文件夹只用封面，详情卡仅悬停时挂轻量预览', async t => {
  const server = await createTestViteServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' });
  t.after(() => server.close());
  const { default: Folder } = await server.ssrLoadModule('/src/components/assets/SeedanceFolderCard.jsx');
  const { default: Detail } = await server.ssrLoadModule('/src/components/assets/SeedanceFolderDetail.jsx');
  const dom = mountMedia(t);
  const frames = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame };
  Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  t.after(() => Object.assign(globalThis, frames));
  const blob = t.mock.fn(async () => new Blob(['original']));
  const fetch = t.mock.method(globalThis, 'fetch', async () => ({ blob }));
  const originalUrl = 'https://preview.invalid/video?original';
  const previewVideoUrl = 'https://preview.invalid/video?preview';
  const posterUrl = 'https://preview.invalid/video?poster';
  const original = toSeedanceMaterialCard({ ...material, assetType: 'video', name: '原片', preview: { available: true, originalUrl } });
  const light = toSeedanceMaterialCard({ ...material, materialId: localId(90), assetType: 'video', name: '有预览',
    preview: { available: true, originalUrl, previewVideoUrl, posterUrl } });
  const open = t.mock.fn();
  const images = [{ type: 'video', url: originalUrl }, { type: 'video', url: previewVideoUrl, posterUrl }];
  const render = video => dom.render(createElement(Fragment, null,
    createElement(Folder, { name: group.name, images }),
    createElement(Detail, { folder: group, assets: [original, video], onPreview: open })));
  await render(light);
  assert.deepEqual(dom.all('img').map(img => img.src), [posterUrl, posterUrl]);
  await dom.fire(dom.all('article')[0], 'mouseover');
  const card = name => dom.all('div').find(node => node.getAttribute('title') === name);
  await dom.fire(card(original.name), 'mouseover');
  assert.equal(dom.created.filter(node => node.tagName === 'VIDEO').length, 0);
  await dom.fire(dom.all('button').find(node => node.getAttribute('aria-label') === '放大查看 原片'), 'click');
  assert.equal(open.mock.calls[0].arguments[0].source_url, originalUrl);
  await dom.fire(card(original.name), 'mouseout');
  await dom.fire(card(light.name), 'mouseover');
  assert.deepEqual(dom.all('video').map(video => video.src), [previewVideoUrl]);
  await dom.fire(card(light.name), 'mouseout');
  assert.equal(dom.all('video').length, 0);
  await dom.fire(card(light.name), 'mouseover');
  await render({ ...light, preview: { available: false } });
  assert.equal(dom.all('video').length, 0);
  assert.deepEqual(dom.all('img').map(img => img.src), [posterUrl]);
  await render({ ...light, previewUnavailable: true });
  assert.equal(dom.all('video').length, 0);
  assert.deepEqual(dom.all('img').map(img => img.src), [posterUrl]);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(blob.mock.callCount(), 0);
});

test('认证素材列表和选择器不会从浏览器缓存取回本地封面', async () => {
  const paths = ['../src/components/assets/SeedanceAssetLibraryPanel.jsx', '../src/components/AssetPickerModal.jsx', '../src/components/assets/AssetPickerSources.jsx'];
  for (const path of paths) {
    const source = await readFile(new URL(path, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /seedance-video-posters|storeVideoPoster|getStoredSeedanceVideoPoster/);
  }
});

test('分镜选材关闭重开保留无预览素材和同预览不同编号', async () => {
  const { normalizeStoryboardReferenceGroups } = await import('../src/utils/referenceMediaAdapter.js');
  const imageIds = [localId(35), localId(36), localId(37)];
  const videoId = localId(38);
  const preview = { available: true, previewUnavailable: false, originalUrl: 'https://preview.invalid/same-image' };
  const image = (id, signed) => toSeedanceReference(toSeedanceMaterialCard({ ...material, materialId: id, preview: signed }));
  const video = toSeedanceReference(toSeedanceMaterialCard({ ...material, materialId: videoId, assetType: 'video', preview: null }));
  const selected = { images: [image(imageIds[0], null), image(imageIds[1], preview), image(imageIds[2], preview)], videos: [video] };
  const reopened = normalizeStoryboardReferenceGroups(JSON.parse(JSON.stringify(selected)));
  assert.deepEqual(reopened.images.map(item => item.materialId), imageIds);
  assert.equal(reopened.images[0].url, null);
  assert.equal(reopened.images[0].assetId, null);
  assert.equal(reopened.videos[0].materialId, videoId);
  assert.equal(reopened.videos[0].url, null);
  assert.equal(normalizeStoryboardReferenceGroups({ images: [...reopened.images, reopened.images[0]] }).images.length, 3);
});

test('分镜表单发出稳定素材编号，载入时重新签发预览', async () => {
  const { normalizeStoryboardReferenceGroups, persistMaterialForm } = await import('../src/utils/referenceMediaAdapter.js');
  const priorUrl = 'https://preview.invalid/prior?signature=old';
  const freshUrl = 'https://preview.invalid/current?signature=new';
  const selected = toSeedanceReference(toSeedanceMaterialCard({
    ...material, preview: { available: true, previewUnavailable: false, originalUrl: priorUrl },
  }));
  const form = persistMaterialForm({ refImages: [selected], refVideos: [], refSubjects: [selected] });
  assert.doesNotMatch(JSON.stringify(form), /signature=old|asset_id/);
  assert.equal(form.refSubjects[0].materialId, materialId);
  assert.equal(form.refImages[0].materialId, materialId);
  const { subjects } = normalizeStoryboardReferenceGroups({ subjects: form.refSubjects, images: form.refImages });
  assert.equal(subjects[0].materialId, materialId);
  assert.equal(subjects[0].url, null);
  const calls = mockFetch([{ assets: [], materials: [{ materialId, available: true, previewUnavailable: false, originalUrl: freshUrl }] }]);

  const source = await readFile(new URL('../src/components/storyboard/GenerateVideoPanel.jsx', import.meta.url), 'utf8');
  const start = source.indexOf('  useEffect(() => {\n    const materialIds = JSON.parse(materialIdsKey);');
  assert.notEqual(start, -1);
  const end = source.indexOf('\n\n  const withMaterialPreview', start);
  let previews;
  let cleanup;
  new Function('useEffect', 'materialIdsKey', 'apiResolveLiveMaterialPreviews', 'setMaterialPreviews', 'showGlobalToast',
    source.slice(start, end),
  )(
    effect => { cleanup = effect(); }, JSON.stringify(subjects.map(item => item.materialId)),
    materials.apiResolveLiveMaterialPreviews, value => { previews = value; },
    (_type, message) => assert.fail(message),
  );
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(applySeedanceReferencePreview(subjects[0], previews.get(materialId)).url, freshUrl);
  assert.equal(calls[0].url, resolvePath);
  assert.deepEqual(JSON.parse(calls[0].options.body), { assetIds: [], materialIds: [materialId] });
  cleanup();
});

test('选材器按认证素材编号判重，同一签名路径的其他认证素材可选', async () => {
  const { matchesAssetPickerReference } = await import('../src/components/assets/AssetPickerData.js');
  const localPreview = 'https://preview.invalid/same-image';
  const isPreSelected = candidate => matchesAssetPickerReference(candidate, { ids: [materialId], urls: [localPreview] });
  assert.equal(isPreSelected({ materialId, url: localPreview }), true);
  assert.equal(isPreSelected({ materialId: localId(45), url: localPreview }), false);
  assert.equal(isPreSelected({ assetId, url: localPreview }), true);
});
