// Transient renderer lag must never destroy the window or drop voice.
// Only tear down the orphaned host voice session when the renderer exits.
function attachSubscriptionVoiceGuard({ window, voice, onRelease = () => {} }) {
  let released = false;
  const release = () => {
    if (released || window.isDestroyed()) return;
    const s = voice.session;
    if (!s || !s.active) return;
    released = true;
    voice.error = '렌더러 프로세스가 종료되어 마이크 연결을 정리했습니다.';
    void voice.stop('render-process-gone');
    onRelease();
  };
  const contents = window.webContents;
  contents.on('render-process-gone', release);
  const dispose = () => {
    contents.removeListener('render-process-gone', release);
  };
  window.once('closed', dispose);
  return dispose;
}
module.exports = { attachSubscriptionVoiceGuard };
