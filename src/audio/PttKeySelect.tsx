import { pttKeyLabels } from './usePttKey';
import type { RecorderState } from './useRecorder';

export function PttKeySelect({ recorder }: { recorder: RecorderState }) {
  return <label className="ptt-key-setting">Клавиша PTT
    <select aria-label="Клавиша разговора" className="desktop-select" value={recorder.pttKey}
      disabled={['opening', 'recording', 'stopping', 'saving'].includes(recorder.phase)}
      onChange={event => recorder.setPttKey(event.target.value as keyof typeof pttKeyLabels)}>
      <option value="ControlRight">Правый Ctrl</option><option value="F8">F8</option>
    </select>
  </label>;
}
