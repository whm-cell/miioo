/** 新建音色录音步骤；确认后将录音交给会话任务管理并返回音色列表。 */
import { useEffect, useRef, useState } from 'react';
import { Button } from '../ui';
import { ModelSelector } from './CreationModelSelector';
import { useWorkbenchAudioModels } from './useWorkbenchModels';
import { showGlobalToast } from '../../stores/toastStore';
import switchIcon from '../../assets/voice-script-switch.svg';
import micIcon from '../../assets/voice-record-mic.svg';
import { voiceRecordingLimits, voiceSampleFormatIssue } from '../../utils/VoiceClonePolicy';

const SCRIPTS = [
  '搬家那天，邻居家的小女孩送来一盆花，说是妈妈让她带来的见面礼。第二天清早，她又踮着脚来敲门，小声问我：“花还好吗？我能每天过来，和你一起给它浇水吗？”',
  '忙碌的早晨，也值得一杯好咖啡。新鲜研磨，慢慢萃取，让浓郁香气唤醒每一份期待。从今天起，把片刻时间留给自己。在第一口醇香里，找到开启今天的好心情。',
  '晚上好，这里是晚安电台。如果今天有些疲惫，就把心事暂时放下。窗外的城市还没睡，而此刻，这首歌只想轻轻陪着你。愿你今晚睡得安稳，明早醒来又有新的期待。',
  '你有没有发现，长大以后，我们越来越擅长安排时间，却很少问自己是否快乐？今天这期节目，想和你聊聊那些被忽略的小愿望。也欢迎你想一想，最近有什么事让你笑出了声。',
  '您好，已为您查询到最新物流信息。您的包裹正在配送中，预计今天下午六点前送达。如需修改收货时间，请告诉我，我来协助您处理。配送员联系您时，还请留意接听电话。',
  '今天没有安排特别的行程，我打算沿着河边走一走，买一束花，再找家小店吃早餐。偶尔这样慢下来，好像也能把普通日子过得很开心。要是碰到有趣的事情，就拍下来分享给你们。',
  '清晨的古镇还带着薄薄的雾，石板路上，早餐铺刚刚开门。跟着热气和香味往前走，也许下一个转角，就藏着你喜欢的风景。不妨找个临窗的位置，听听小镇苏醒的声音。',
  '为什么下雨之后，空气闻起来格外清新？一部分气味来自泥土中的微生物。雨滴落地时，会把这些气味带进空气，送到我们的鼻尖。尤其久旱后的第一场雨，这种气味往往更明显。',
  '这个周末，把快乐安排上！河畔生活节即将开场，现场有音乐演出、手作市集，还有你喜欢的街头美食。带上朋友，一起来逛逛吧！从午后逛到日落，总有一份惊喜等着你发现。',
  '以前，我总觉得，只有走得足够快，才不会落后。后来才发现，停下来看看身边的人，认真吃一顿饭，也是在好好地向前生活。现在的我，开始愿意给自己多一点时间和耐心。',
];

export default function CreationVoiceRecordingStep({ metadata, onCancel, onGenerate }) {
  const [scriptIndex, setScriptIndex] = useState(0);
  const [status, setStatus] = useState('idle');
  const [audioUrl, setAudioUrl] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [authorized, setAuthorized] = useState(false);
  const resources = useRef({ recorder: null, stream: null, url: '', disposed: false });
  const directory = useWorkbenchAudioModels('clone');
  const modelOptions = directory.models.map(item => ({ value: item.modelRef, label: item.name }));
  const model = directory.models.find(item => item.modelRef === selectedModel) ?? directory.models[0];
  const limits = voiceRecordingLimits(model?.parameters);
  const formatIssue = voiceSampleFormatIssue(model?.parameters);
  useEffect(() => {
    const current = resources.current;
    current.disposed = false;
    return () => {
      current.disposed = true;
      if (current.recorder?.state === 'recording') current.recorder.stop();
      current.stream?.getTracks().forEach((track) => track.stop());
      if (current.url) URL.revokeObjectURL(current.url);
    };
  }, []);
  useEffect(() => {
    if (status !== 'recording') return undefined;
    const timer = setInterval(() => {
      const elapsed = Math.floor((performance.now() - resources.current.startedAt) / 1000);
      setSeconds(Math.min(limits.max, elapsed));
      if (elapsed >= limits.max && resources.current.recorder?.state === 'recording') {
        resources.current.recorder.stop();
        showGlobalToast('已达到录音时长上限，录音已自动停止', 'info');
      }
    }, 250);
    return () => clearInterval(timer);
  }, [status, limits.max]);
  const record = async () => {
    if (status === 'recording') {
      if (performance.now() - resources.current.startedAt < limits.min * 1000) {
        showGlobalToast(`录音时长不足 ${limits.min} 秒，请继续录制`, 'warning');
        return;
      }
      resources.current.recorder.stop();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { setError('当前浏览器不支持录音，请使用支持录音的浏览器及 HTTPS 环境'); return; }
    if (!model) return;
    setError('');
    setAuthorized(false);
    if (resources.current.url) URL.revokeObjectURL(resources.current.url);
    resources.current.url = '';
    resources.current.blob = null;
    setAudioUrl('');
    setStatus('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (resources.current.disposed) { stream.getTracks().forEach((track) => track.stop()); return; }
      resources.current.stream = stream;
      const recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (event) => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop());
        if (resources.current.disposed) return;
        if (resources.current.url) URL.revokeObjectURL(resources.current.url);
        const blob = new Blob(chunks, { type: recorder.mimeType });
        if (blob.size > limits.bytes) { setError('录音文件超过当前模型上限，请缩短录音后重试'); setStatus('idle'); return; }
        if (!blob.size) { setError('没有录到声音，请重新录音'); setStatus('idle'); return; }
        resources.current.blob = blob;
        resources.current.url = URL.createObjectURL(blob);
        setAudioUrl(resources.current.url);
        setStatus('ready');
      };
      resources.current.recorder = recorder;
      setSeconds(0);
      setAudioUrl('');
      recorder.start();
      resources.current.startedAt = performance.now();
      setStatus('recording');
    } catch (reason) {
      resources.current.stream?.getTracks().forEach((track) => track.stop());
      if (!resources.current.disposed) { setStatus('idle'); setError(reason.name === 'NotAllowedError' ? '无法使用麦克风，请允许麦克风权限后重试' : '录音启动失败，请检查麦克风后重试'); }
    }
  };
  return <>
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px', fontSize: '14px' }} className="text-text-secondary">
      <span>请朗读下面的文字</span>
      <Button variant="link" disabled={status === 'recording' || status === 'requesting'} icon={<img src={switchIcon} alt="" width={16} height={16} />} contentClassName="!text-[12px] !text-text-secondary" onClick={() => { setScriptIndex((value) => (value + 1) % SCRIPTS.length); setAudioUrl(''); setAuthorized(false); setStatus('idle'); if (resources.current.url) URL.revokeObjectURL(resources.current.url); resources.current.url = ''; resources.current.blob = null; }}>换一个</Button>
    </div>
    <div className="rounded-medium border border-input-border-normal bg-input-bg-normal text-text-primary" style={{ padding: '8px 12px', fontSize: '14px', lineHeight: '22px' }}>{SCRIPTS[scriptIndex]}</div>
    <div style={{ flex: 1, minHeight: '160px', display: 'flex', flexDirection: 'column', alignItems: 'center', paddingTop: '76px', gap: '12px' }}>
      <button type="button" aria-label={status === 'recording' ? '停止录音' : '开始录音'} disabled={!model || status === 'requesting'} onClick={record} style={{ width: '40px', height: '40px', padding: 0, border: 0, borderRadius: '50%', background: '#FFFFFF', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}>
        {status === 'recording' ? <span style={{ width: '14px', height: '14px', background: 'var(--color-status-wrong)', borderRadius: '2px' }} /> : <img src={micIcon} alt="" width={18} height={18} />}
      </button>
      <span className="text-text-secondary" style={{ fontSize: '12px' }}>{status === 'recording' ? `停止录音 ${seconds}s` : status === 'requesting' ? '正在请求麦克风权限' : status === 'ready' ? '重新录音' : '开始录音'}</span>
      {audioUrl && <audio controls src={audioUrl} style={{ height: '32px', maxWidth: '100%' }} />}
      {error && <div role="alert" className="text-status-wrong" style={{ fontSize: '12px' }}>{error}</div>}
    </div>
    {directory.error && <div role="alert" className="text-text-danger">{directory.error} <Button variant="link" onClick={directory.retry}>重新读取</Button></div>}
    {formatIssue && <div role="alert" className="text-text-danger">{formatIssue}</div>}
    {model && <p className="text-text-secondary">录音 {limits.min}–{limits.max} 秒，最多 {limits.bytes / 1024 ** 2} MiB</p>}
    <label className="inline-flex items-center gap-[8px] text-text-secondary"><input type="checkbox" checked={authorized} onChange={event => setAuthorized(event.target.checked)} />我已获得该录音样本用于克隆的授权</label>
    <footer style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', paddingTop: '16px' }}>
      <ModelSelector value={model?.modelRef ?? (directory.loading ? '加载中' : '暂无可用模型')} options={modelOptions} onChange={setSelectedModel} disabled={directory.loading || !modelOptions.length || status === 'recording'} />
      <div style={{ display: 'flex', gap: '12px' }}>
        <Button variant="secondary" onClick={onCancel}>取消</Button>
        <Button variant="primary" disabled={status !== 'ready' || !model || !authorized || Boolean(formatIssue)} onClick={() => {
          if (formatIssue || resources.current.submitted || !onGenerate) return;
          resources.current.submitted = true;
          onGenerate({
            ...metadata, modelRef: model.modelRef, capabilities: model.parameters, audio: resources.current.blob,
            sampleAuthorization: authorized, scriptId: 'S' + String(scriptIndex + 1).padStart(2, '0'),
          });
        }}>开始生成</Button>
      </div>
    </footer>
  </>;
}
