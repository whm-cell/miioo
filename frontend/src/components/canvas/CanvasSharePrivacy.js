const TOP_LEVEL_FIELDS = ['title', 'document', 'nodeStates'];
const DOCUMENT_FIELDS = ['schemaVersion', 'engine', 'engineVersion', 'records', 'businessBindings', 'viewport'];
const RECORD_FIELDS = ['id', 'type', 'x', 'y', 'props'];
const LAYOUT_FIELDS = ['nodeType', 'parentId', 'width', 'height', 'groupWidth', 'groupHeight', 'assetId'];
const BINDING_FIELDS = ['id', 'fromId', 'toId', 'role', 'order', 'enabled'];
const STATE_FIELDS = ['nodeId', 'currentResultId', 'outputs'];
const OUTPUT_FIELDS = ['resultId', 'index', 'text', 'assetId'];

const allowed = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every((key) => keys.includes(key));

export function assertCanvasSharePrivacy(payload) {
  const document = payload?.document;
  if (!allowed(payload, TOP_LEVEL_FIELDS) || typeof payload.title !== 'string' || !allowed(document, DOCUMENT_FIELDS)
    || document.engine !== 'xyflow' || document.schemaVersion !== 1 || !Array.isArray(document.records)
    || !Array.isArray(document.businessBindings) || !allowed(document.viewport, ['x', 'y', 'zoom']) || !Array.isArray(payload.nodeStates)) {
    throw new Error('分享文档格式不符合公开协议');
  }
  const idPattern = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
  const nodeId = (value) => typeof value === 'string' && idPattern.test(value);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const error = () => { throw new Error('分享数据包含未公开的节点或结果信息'); };
  for (const record of document.records) {
    if (!allowed(record, RECORD_FIELDS) || !nodeId(record.id) || !allowed(record.props, LAYOUT_FIELDS)
      || !['canvasGroup', 'free-canvas-node'].includes(record.type)
      || (record.type === 'free-canvas-node' && !['text', 'image', 'video', 'audio'].includes(record.props.nodeType))
      || (record.props.assetId !== undefined && !uuid.test(record.props.assetId))
      || (record.props.parentId !== undefined && !nodeId(record.props.parentId))
      || ['width', 'height', 'groupWidth', 'groupHeight'].some((key) => Object.hasOwn(record.props, key) && !Number.isFinite(record.props[key]))) error();
  }
  for (const edge of document.businessBindings) {
    if (!allowed(edge, BINDING_FIELDS) || !nodeId(edge.id) || !nodeId(edge.fromId) || !nodeId(edge.toId)
      || !['prompt', 'reference'].includes(edge.role) || !Number.isInteger(edge.order) || typeof edge.enabled !== 'boolean') error();
  }
  for (const state of payload.nodeStates) {
    if (!allowed(state, STATE_FIELDS) || !nodeId(state.nodeId) || !Array.isArray(state.outputs)
      || (state.currentResultId !== null && !uuid.test(state.currentResultId))) error();
    for (const output of state.outputs) {
      if (!allowed(output, OUTPUT_FIELDS) || !uuid.test(output.resultId) || !Number.isInteger(output.index)
        || output.index < 0 || (Object.hasOwn(output, 'text') === Object.hasOwn(output, 'assetId'))
        || (Object.hasOwn(output, 'text') ? typeof output.text !== 'string' : !uuid.test(output.assetId))) error();
    }
    if (state.currentResultId !== null && !state.outputs.some((output) => output.resultId === state.currentResultId)) error();
  }
}
