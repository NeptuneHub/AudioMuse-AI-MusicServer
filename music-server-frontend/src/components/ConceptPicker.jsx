import React, { useState } from 'react';

const DIRECTIONS = [['more', 'More'], ['less', 'Less']];

export default function ConceptPicker({ catalog, value, onChange }) {
  const [open, setOpen] = useState(false);
  const { categories, steps, start, max } = catalog;
  const full = value.length >= max;
  const change = (term, update) => onChange(value.map(concept => (concept.term === term ? { ...concept, ...update } : concept)));

  return (
    <section aria-label="Refine the sound">
      <h2 className="text-sm text-gray-300">Refine the sound (optional)</h2>
      <p className="text-xs text-gray-500 mt-1">
        More works best on a word that is already in your search. Less pushes a sound away.
      </p>

      {value.length > 0 && (
        <ul className="mt-3 divide-y divide-dark-600 border-y border-dark-600">
          {value.map(({ term, direction, weight }) => (
            <li key={term} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
              <span className="flex-1 min-w-[75%] sm:min-w-0 text-white">{term}</span>
              <button
                type="button"
                aria-label={`Remove ${term}`}
                onClick={() => onChange(value.filter(concept => concept.term !== term))}
                className="p-2 sm:order-1 text-gray-400 hover:text-red-400"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
              <span role="group" aria-label={`${term}: more or less`} className="inline-flex rounded-lg border border-gray-600 overflow-hidden text-sm">
                {DIRECTIONS.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={direction === key}
                    onClick={() => change(term, { direction: key })}
                    className={`px-3 py-1.5 ${direction === key ? 'bg-teal-500/20 text-teal-300 font-semibold' : 'bg-gray-900 text-gray-400 hover:bg-gray-700'}`}
                  >
                    {label}
                  </button>
                ))}
              </span>
              <label className="flex flex-1 sm:flex-none items-center gap-2 text-xs text-gray-400">
                Strength
                <input
                  type="range"
                  min="0"
                  max={steps.length - 1}
                  step="1"
                  value={steps.indexOf(weight)}
                  onChange={event => change(term, { weight: steps[Number(event.target.value)] })}
                  className="flex-1 min-w-0 sm:w-28 bg-gray-600 rounded-lg"
                />
                <span className="w-5 text-right">{weight}</span>
              </label>
            </li>
          ))}
        </ul>
      )}

      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="mt-3 px-3 py-2 text-sm rounded-lg border border-dark-500 bg-dark-600 text-gray-300 hover:text-accent-400 hover:border-accent-500/50"
      >
        {open ? 'Close the list' : 'Add a concept'}
      </button>

      {open && (
        <div className="mt-3 max-h-80 overflow-y-auto rounded-lg border border-dark-500 bg-dark-800 p-3 space-y-4">
          {full && <p className="text-sm text-yellow-300">You can use up to {max} concepts at once.</p>}
          {categories.map(({ category, label, terms }) => (
            <div key={category}>
              <h3 className="text-xs font-semibold text-gray-400 mb-2">{label}</h3>
              <div className="flex flex-wrap gap-2">
                {terms.map(({ term }) => (
                  <button
                    key={term}
                    type="button"
                    disabled={full || value.some(concept => concept.term === term)}
                    onClick={() => onChange([...value, { term, direction: 'more', weight: start }])}
                    className="px-3 py-1.5 text-sm rounded-full border border-dark-500 bg-dark-600 text-gray-300 hover:text-accent-400 hover:border-accent-500/50 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {term}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
