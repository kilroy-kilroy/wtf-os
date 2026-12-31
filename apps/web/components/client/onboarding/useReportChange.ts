import { useEffect, useRef } from 'react';

/** Tell the wizard about edits as they happen (for autosave), not just on Next. */
export function useReportChange<T>(value: T, onChange: (value: T) => void) {
  const reported = useRef(value);
  const latestOnChange = useRef(onChange);

  useEffect(() => {
    latestOnChange.current = onChange;
  });

  useEffect(() => {
    if (reported.current === value) return;
    reported.current = value;
    latestOnChange.current(value);
  }, [value]);
}
