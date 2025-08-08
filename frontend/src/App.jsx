
import React, { useEffect, useState } from 'react';
import io from 'socket.io-client';
import { LineChart, Line, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';

const BACKEND = import.meta.env.VITE_BACKEND_URL || 'http://localhost:5000';
const socket = io(BACKEND);

function PriceChart({data}) {
  if(!data || data.length === 0) return <div className="h-48 flex items-center justify-center text-gray-400">No history</div>;
  const mapped = data.map(row => ({ t: new Date(row.ts).toLocaleTimeString(), p: row.price }));
  return (
    <ResponsiveContainer width="100%" height={220}>
      <LineChart data={mapped}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="t" /><YAxis /><Tooltip /><Line type="monotone" dataKey="p" stroke="#4F46E5" dot={false} /></LineChart>
    </ResponsiveContainer>
  );
}

export default function App() {
  const [watchlist, setWatchlist] = useState([]);
  const [idField, setIdField] = useState('');
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState([]);
  const [alerts, setAlerts] = useState([]);

  useEffect(()=> {
    fetch(`${BACKEND}/api/last-prices`).then(r=>r.json()).then(setWatchlist).catch(()=>{});

    socket.on('update', data => {
      setWatchlist(prev => {
        const found = prev.find(i=>i.item_id===data.item.id);
        if(found) {
          return prev.map(i => i.item_id === data.item.id ? {...i, price: data.item.price} : i);
        } else {
          return [ {...{item_id: data.item.id, name: data.item.name, price: data.item.price}}, ...prev ];
        }
      });
    });
    socket.on('drop', payload => {
      setAlerts(a=> [payload, ...a].slice(0,50));
      if (window?.electron?.notify) {
        window.electron.notify(payload.item.name, `${payload.old_price} → ${payload.new_price} R$ (${payload.drop_pct}%)`);
      } else if (Notification && Notification.permission === 'granted') {
        new Notification(`Drop: ${payload.item.name}`, { body: `${payload.old_price} → ${payload.new_price} R$ (${payload.drop_pct}%)` });
      }
    });

    return () => { socket.off(); };
  }, []);

  async function addById() {
    const id = idField.trim();
    if(!id) return;
    await fetch(`${BACKEND}/api/watchlist`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ id })});
    const wl = await (await fetch(`${BACKEND}/api/last-prices`)).json();
    setWatchlist(wl);
    setIdField('');
  }

  async function removeItem(id) {
    await fetch(`${BACKEND}/api/watchlist/${id}`, { method:'DELETE' });
    setWatchlist(prev => prev.filter(i => i.item_id !== id));
  }

  async function setThreshold(id, value) {
    await fetch(`${BACKEND}/api/watchlist/${id}/threshold`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ threshold: Number(value) })});
    setWatchlist(prev => prev.map(i => i.item_id === id ? {...i, threshold: Number(value)} : i));
  }

  async function openItem(item) {
    const url = `https://www.roblox.com/catalog/${item.item_id||item.id}/`;
    if (window?.electron?.openUrl) {
      window.electron.openUrl(url);
    } else {
      window.open(url, '_blank');
    }
  }

  async function loadHistory(item) {
    setSelected(item);
    const res = await fetch(`${BACKEND}/api/history/${item.item_id||item.id}?days=7`);
    const h = await res.json();
    setHistory(h);
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <header className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold">Limited Monitor (Electron)</h1>
        <div className="flex gap-2">
          <input value={idField} onChange={e=>setIdField(e.target.value)} placeholder="Add item by ID" className="px-3 py-2 rounded border" />
          <button onClick={addById} className="px-3 py-2 rounded bg-indigo-600 text-white">Add</button>
        </div>
      </header>

      <main className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2">
          <div className="bg-white rounded p-4 shadow mb-4">
            <h2 className="font-semibold mb-2">Watchlist</h2>
            <div className="space-y-3">
              {watchlist.map(i => (
                <div key={i.item_id} className="flex justify-between items-center p-3 border rounded">
                  <div>
                    <div className="font-medium">{i.name || `#${i.item_id}`}</div>
                    <div className="text-sm text-gray-500">ID: {i.item_id}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-lg font-bold">{i.price ?? '—'} R$</div>
                    <div className="flex gap-2 items-center mt-2">
                      <input type="number" defaultValue={i.threshold || 20} onBlur={e=>setThreshold(i.item_id, e.target.value)} className="w-20 px-2 py-1 border rounded text-xs"/>
                      <button onClick={()=>loadHistory(i)} className="px-3 py-1 border rounded text-xs">Chart</button>
                      <button onClick={()=>openItem(i)} className="px-3 py-1 rounded bg-indigo-600 text-white text-xs">Open</button>
                      <button onClick={()=>removeItem(i.item_id)} className="px-3 py-1 rounded border text-xs">Remove</button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded p-4 shadow">
            <h2 className="font-semibold mb-2">Alerts</h2>
            <div className="space-y-2 max-h-64 overflow-auto">
              {alerts.map((a,i)=>(
                <div key={i} className="p-2 border rounded flex justify-between items-center">
                  <div>
                    <div className="font-medium">{a.item.name}</div>
                    <div className="text-xs text-gray-500">{a.drop_pct}% drop</div>
                  </div>
                  <div className="text-right">
                    <div>{a.new_price} R$</div>
                    <button onClick={()=>openItem(a.item)} className="text-xs text-blue-600">Open</button>
                  </div>
                </div>
              ))}
              {alerts.length===0 && <div className="text-sm text-gray-400">No alerts yet</div>}
            </div>
          </div>
        </section>

        <aside>
          <div className="bg-white rounded p-4 shadow mb-4">
            <h3 className="font-semibold mb-2">Selected</h3>
            {selected ? (
              <>
                <div className="font-medium">{selected.name}</div>
                <div className="text-sm text-gray-500">ID: {selected.item_id}</div>
                <div className="mt-3"><button onClick={()=>openItem(selected)} className="w-full px-3 py-2 bg-indigo-600 text-white rounded">Open on Roblox</button></div>
              </>
            ) : <div className="text-sm text-gray-400">No item selected</div>}
          </div>

          <div className="bg-white rounded p-4 shadow">
            <h3 className="font-semibold mb-2">Price Chart</h3>
            <PriceChart data={history} />
          </div>
        </aside>
      </main>
    </div>
  );
}
