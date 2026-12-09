import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { mockFetch, request, storage } from './lib/mio-contract-harness.mjs';
import { captureOnelinkCallback, rememberOnelinkFlow } from '../src/utils/OnelinkLoginFlow.js';
import { notifyWechatBindingResult, readWechatBindingResult } from '../src/utils/WechatBindingFlow.js';
import { applySeedanceReferencePreview, toSeedanceMaterialCard, toSeedanceReference } from '../src/components/assets/SeedanceMaterialView.js';

const [{ readWechatReturnQrId }, { openMaterialAuthSession }, { validateSeedanceUpload }, auth, user, materials] = await Promise.all([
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
  revision: 3, materialCount: 1, lastSyncedAt: null, lastSyncStatus: null, lastSyncErrorCode: null,
};
const material = {
  materialId, groupId, sourceAssetId: assetId, assetType: 'image', name: 'portrait.png',
  state: 'active', revision: 4, lastSyncedAt: null, errorCode: null, pollAfterMs: 0,
};
const operation = {
  operationId, kind: 'create_group', state: 'succeeded', resultLocalId: groupId, errorCode: null, pollAfterMs: 0,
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
  const runGuard = (refSubjects, refVideos) => verify(storyboard, '  async function handleGenerate() {', '    const routeReferenceCaps', 'handleGenerate', {
    loading: false, canGenerate: true,
    referenceMode: 'all', VIDEO_REFERENCE_MODES: { FRAME: 'frame' }, fullPrompt: '', refSubjects, refImages: [],
    refVideos, refAudios: [], onShowToast: (message, level) => messages.push([message, level]),
  });
  assert.equal(await runGuard([], references), undefined);
  assert.deepEqual(messages, [['请从分镜主体引用使用已认证的素材。', 'warning']]);
  assert.equal(await runGuard(references, []), true);
  assert.equal(messages.length, 1);
});

test('真人认证弹窗用三秒读取，已完成组被明确删除后才允许下次新建', async () => {
  const dialog = await readFile(new URL('../src/components/creation/CreationLiveMaterialModal.jsx', import.meta.url), 'utf8');
  const start = dialog.indexOf('  async function showAuthSession');
  const finish = dialog.indexOf('  const handleDismissAuthError', start);
  const waiting = [];
  const messages = [];
  const states = [];
  const authScope = { current: null };
  const owner = 'auth-owner-deleted';
  const { forgetMaterialAuthSession } = await import('../src/components/assets/SeedanceAuthSession.js');
  const handlers = {
    ...materials, authScope, openMaterialAuthSession, forgetMaterialAuthSession,
    getAuthSessionUserId: () => owner, setQrState: value => states.push(value),
    setAuthError: value => messages.push(value),
    setPendingGroupName: () => { throw new Error('删除组不能进入成功状态'); },
    stopAuth: () => { authScope.current.controller.abort(); authScope.current = null; },
    setTimeout: (fn, delay) => waiting.push({ fn, delay }), clearTimeout: () => {},
  };
  const open = new Function(...Object.keys(handlers), dialog.slice(start, finish) + '\nreturn handleAddNew;')(
    ...Object.values(handlers),
  );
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
