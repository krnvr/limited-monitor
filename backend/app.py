# backend/app.py
import os
import time
import threading
import sqlite3
from datetime import datetime, timedelta
from flask import Flask, request, jsonify
from flask_socketio import SocketIO
import requests
import rolimons
from dotenv import load_dotenv

load_dotenv(dotenv_path=os.path.join(os.path.dirname(__file__), '.env'))

DB_PATH = os.getenv('DB_PATH', os.path.join(os.path.dirname(__file__), 'data.sqlite'))
POLL_INTERVAL = int(os.getenv('POLL_INTERVAL_MS', '5000')) / 1000.0
DISCORD_WEBHOOK = os.getenv('DISCORD_WEBHOOK', '').strip()
DEFAULT_THRESHOLD = float(os.getenv('DEFAULT_THRESHOLD', '20'))
HISTORY_RETENTION_DAYS = int(os.getenv('HISTORY_RETENTION_DAYS', '90'))

app = Flask(__name__)
socketio = SocketIO(app, cors_allowed_origins='*')

conn = sqlite3.connect(DB_PATH, check_same_thread=False)
c = conn.cursor()
c.executescript("""
CREATE TABLE IF NOT EXISTS watchlist (
  item_id TEXT PRIMARY KEY,
  name TEXT,
  thumbnail TEXT,
  threshold REAL DEFAULT %f,
  last_price INTEGER DEFAULT 0,
  created_at INTEGER DEFAULT (strftime('%%s','now'))
);
CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT,
  ts INTEGER,
  price INTEGER
);
CREATE INDEX IF NOT EXISTS idx_history_item_ts ON history(item_id, ts);
""" % DEFAULT_THRESHOLD)
conn.commit()

lock = threading.Lock()

def add_or_update_watch(item_id, threshold=None):
    item_id = str(item_id)
    info = fetch_item_info(item_id)
    threshold = threshold if threshold is not None else DEFAULT_THRESHOLD
    c.execute("INSERT OR REPLACE INTO watchlist (item_id, name, thumbnail, threshold, last_price) VALUES (?, ?, ?, ?, COALESCE((SELECT last_price FROM watchlist WHERE item_id=?), 0))",
              (item_id, info.get('name'), info.get('thumbnail'), threshold, item_id))
    conn.commit()
    return info

def remove_watch(item_id):
    c.execute("DELETE FROM watchlist WHERE item_id=?", (str(item_id),))
    conn.commit()

def set_threshold(item_id, threshold):
    c.execute("UPDATE watchlist SET threshold=? WHERE item_id=?", (threshold, str(item_id)))
    conn.commit()

def list_watch():
    c.execute("SELECT item_id, name, thumbnail, threshold, last_price, created_at FROM watchlist ORDER BY created_at DESC")
    rows = c.fetchall()
    return [dict(item_id=r[0], name=r[1], thumbnail=r[2], threshold=r[3], last_price=r[4], created_at=r[5]) for r in rows]

def insert_history(item_id, ts, price):
    c.execute("INSERT INTO history (item_id, ts, price) VALUES (?, ?, ?)", (str(item_id), int(ts), int(price)))
    conn.commit()

def get_history(item_id, days=7):
    since = int((datetime.utcnow() - timedelta(days=days)).timestamp())
    c.execute("SELECT ts, price FROM history WHERE item_id=? AND ts>=? ORDER BY ts ASC", (str(item_id), since))
    rows = c.fetchall()
    return [{'ts': r[0]*1000, 'price': r[1]} for r in rows]

def fetch_item_info(item_id):
    try:
        item = rolimons.item(int(item_id))
        info = {
            'id': str(item_id),
            'name': getattr(item, 'name', f'#{item_id}'),
            'thumbnail': getattr(item, 'thumbnail', None),
            'url': f'https://www.roblox.com/catalog/{item_id}/'
        }
        return info
    except Exception:
        return {'id': str(item_id), 'name': f'#{item_id}', 'thumbnail': None, 'url': f'https://www.roblox.com/catalog/{item_id}/'}

def fetch_current_price(item_id):
    try:
        item = rolimons.item(int(item_id))
        price = None
        if hasattr(item, 'value'): price = item.value
        elif hasattr(item, 'rap'): price = item.rap
        if price is None:
            if hasattr(item, 'get_recent_sales'):
                sales = item.get_recent_sales()
                if sales and len(sales) > 0:
                    price = getattr(sales[-1], 'new_rap', None) or getattr(sales[-1], 'old_rap', None)
        return int(price) if price is not None else None
    except Exception:
        return None

def send_discord_alert(payload):
    if not DISCORD_WEBHOOK:
        return
    try:
        embed = {
            "username": "LimitedMonitor",
            "embeds": [
                {
                    "title": payload['item']['name'],
                    "url": payload['item']['url'],
                    "fields": [
                        {"name":"Old", "value": f"{payload['old_price']} R$", "inline": True},
                        {"name":"New", "value": f"{payload['new_price']} R$", "inline": True},
                        {"name":"Drop", "value": f"{payload['drop_pct']}%", "inline": True}
                    ],
                    "timestamp": datetime.utcfromtimestamp(payload['ts']).isoformat() + "Z"
                }
            ]
        }
        requests.post(DISCORD_WEBHOOK, json=embed, timeout=5)
    except Exception as e:
        print("Discord webhook error:", e)

def poller_loop():
    while True:
        try:
            watches = list_watch()
            now_ts = int(datetime.utcnow().timestamp())
            for w in watches:
                item_id = w['item_id']
                price = fetch_current_price(item_id)
                if price is None:
                    continue
                insert_history(item_id, now_ts, price)
                last_price = w.get('last_price') or price
                c.execute("UPDATE watchlist SET last_price=? WHERE item_id=?", (price, item_id))
                conn.commit()
                if price < last_price:
                    drop_pct = round(((last_price - price) / last_price) * 100, 2) if last_price > 0 else 0.0
                    threshold = float(w.get('threshold', DEFAULT_THRESHOLD))
                    if drop_pct >= threshold:
                        payload = {
                            'item': {'id': item_id, 'name': w.get('name') or f'#{item_id}', 'url': f'https://www.roblox.com/catalog/{item_id}/'},
                            'old_price': last_price,
                            'new_price': price,
                            'drop_pct': drop_pct,
                            'ts': now_ts
                        }
                        socketio.emit('drop', payload, broadcast=True)
                        send_discord_alert(payload)
                socketio.emit('update', {'item': {'id': item_id, 'name': w.get('name'), 'price': price, 'url': f'https://www.roblox.com/catalog/{item_id}/'}}, broadcast=True)
        except Exception as e:
            print("Poller error:", e)
        time.sleep(POLL_INTERVAL)

def aggregation_job():
    while True:
        try:
            cutoff = int((datetime.utcnow() - timedelta(days=HISTORY_RETENTION_DAYS)).timestamp())
            c.execute("SELECT DISTINCT item_id FROM history")
            items = [r[0] for r in c.fetchall()]
            for item in items:
                c.execute("SELECT ts, price FROM history WHERE item_id=? AND ts<? ORDER BY ts ASC", (item, cutoff))
                rows = c.fetchall()
                if not rows:
                    continue
                from collections import defaultdict
                days = defaultdict(list)
                for ts, price in rows:
                    day = datetime.utcfromtimestamp(ts).date()
                    days[day].append(price)
                for day, prices in days.items():
                    avg = int(sum(prices) / len(prices))
                    midday = int(datetime.combine(day, datetime.min.time()).timestamp() + 12*3600)
                    c.execute("INSERT INTO history (item_id, ts, price) VALUES (?, ?, ?)", (item, midday, avg))
                c.execute("DELETE FROM history WHERE item_id=? AND ts<?", (item, cutoff))
                conn.commit()
        except Exception as e:
            print("Aggregation error:", e)
        time.sleep(24*3600)

from flask import send_from_directory

@app.route('/api/watchlist', methods=['GET'])
def api_watchlist():
    return jsonify(list_watch())

@app.route('/api/watchlist', methods=['POST'])
def api_add_watch():
    data = request.get_json() or {}
    item_id = data.get('id')
    threshold = data.get('threshold')
    if not item_id:
        return jsonify({'error': 'id required'}), 400
    info = add_or_update_watch(item_id, threshold)
    return jsonify({'ok': True, 'item': info})

@app.route('/api/watchlist/<item_id>', methods=['DELETE'])
def api_remove_watch(item_id):
    remove_watch(item_id)
    return jsonify({'ok': True})

@app.route('/api/watchlist/<item_id>/threshold', methods=['POST'])
def api_set_threshold(item_id):
    data = request.get_json() or {}
    threshold = data.get('threshold')
    set_threshold(item_id, threshold)
    return jsonify({'ok': True})

@app.route('/api/history/<item_id>')
def api_history(item_id):
    days = int(request.args.get('days', 7))
    return jsonify(get_history(item_id, days=days))

@app.route('/health')
def health():
    return jsonify({'ok': True})

if __name__ == '__main__':
    t = threading.Thread(target=poller_loop, daemon=True)
    t.start()
    t2 = threading.Thread(target=aggregation_job, daemon=True)
    t2.start()
    port = int(os.getenv('BACKEND_PORT', '5000'))
    socketio.run(app, host='127.0.0.1', port=port)
