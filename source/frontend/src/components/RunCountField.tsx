import { clampRunCount, MAX_REPEAT_RUNS } from '../services/repeatRuns';

interface RunCountFieldProps {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}

/**
 * Small "Runs" count input for the suite run form: run the identical
 * configuration N times (1-10, matching the backend batch fan-out bound).
 */
function RunCountField({ value, onChange, disabled }: RunCountFieldProps) {
  return (
    <label
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: '6px',
        fontSize: '13px',
        color: '#475569',
      }}
      title={`Start this test configuration N times (1-${MAX_REPEAT_RUNS})`}
    >
      Runs
      <input
        type="number"
        min={1}
        max={MAX_REPEAT_RUNS}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(clampRunCount(Number(e.target.value)))}
        data-testid="run-count-input"
        style={{
          width: '56px',
          padding: '6px 8px',
          border: '1px solid #e2e8f0',
          borderRadius: '8px',
          fontSize: '14px',
        }}
      />
    </label>
  );
}

export default RunCountField;
