import React from 'react';

export const VOCAL_MODES = [['mixed', 'Mixed'], ['instrumental_only', 'Only'], ['vocals_only', 'Exclude']];

export default function InstrumentalFilter({ value, onChange, compact = false }) {
  return (
    <div role="group" aria-label="Instrumental" className={`flex items-center gap-2 text-gray-300 ${compact ? 'text-xs' : 'text-sm'}`}>
      Instrumental:
      <span className="inline-flex rounded-lg border border-gray-600 overflow-hidden">
        {VOCAL_MODES.map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={value === mode}
            onClick={() => onChange(mode)}
            className={`px-3 ${compact ? 'py-1.5' : 'py-2'} ${value === mode ? 'bg-teal-500/20 text-teal-300 font-semibold' : 'bg-gray-900 text-gray-400 hover:bg-gray-700'}`}
          >
            {label}
          </button>
        ))}
      </span>
    </div>
  );
}
