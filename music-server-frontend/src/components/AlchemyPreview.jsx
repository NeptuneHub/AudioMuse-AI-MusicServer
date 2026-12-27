import React, { useEffect, useRef, useState } from 'react';
import { createMusicMap } from '../map/musicMap';

const COLORS = { Result: '#60a5fa', 'Filtered out': '#6b7280', Included: '#34d399', Excluded: '#f87171' };

function toPoints(items, genre) {
  return (items || []).filter(item => item.embedding_2d).map((item, index) => ({
    id: `${genre}-${index}`, x: item.embedding_2d[0], y: item.embedding_2d[1],
    title: item.title || item.name || String(item.item_id || genre), artist: item.author || item.artist || '', genre,
  }));
}

export default function AlchemyPreview({ data, onClose }) {
  const hostRef = useRef(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const picked = [...toPoints(data.sub_points, 'Excluded'), ...toPoints(data.add_points, 'Included')];
    const points = [...toPoints(data.filtered_out, 'Filtered out'), ...toPoints(data.results, 'Result'), ...picked];
    const centers = [['Included', data.add_centroid_2d], ['Excluded', data.subtract_centroid_2d]]
      .filter(([, center]) => center).map(([name, [x, y]]) => ({ name, count: 1, x, y }));
    const map = createMusicMap({ host: hostRef.current, colors: COLORS, onPick: () => {}, onError: setMessage });
    setMessage(points.length ? '' : 'There is nothing to show.');
    map.load(points, centers).then(drawn => { if (drawn) map.setSelection(picked); })
      .catch(error => setMessage(`The preview did not load: ${error.message}`));
    return () => map.destroy();
  }, [data]);

  return (
    <section className="mt-6 border border-gray-700 rounded-lg p-3 sm:p-4 bg-gray-800">
      <div className="flex justify-between items-center mb-3">
        <h2 className="text-lg font-semibold text-teal-300">Preview: {(data.results || []).length} songs</h2>
        <button type="button" aria-label="Close the preview" onClick={onClose} className="text-gray-400 hover:text-white text-2xl px-2">&times;</button>
      </div>
      <div ref={hostRef} className="music-map">
        {message && <div className="map-message">{message}</div>}
      </div>
      <div className="mt-2 flex flex-wrap gap-3 text-xs text-gray-300">
        {Object.entries(COLORS).map(([name, color]) => (
          <span key={name} className="inline-flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-full" style={{ backgroundColor: color }} />{name}
          </span>
        ))}
      </div>
    </section>
  );
}
