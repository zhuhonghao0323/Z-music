import http from 'node:http';
import fs from 'node:fs';

// 假 WebDAV：内存里维护一份 beans-sync.json，支持 PROPFIND/MKCOL/GET/PUT(If-Match)
const initial = {
  schema: 'beans.sync.v1',
  revision: 3,
  updatedAt: 1795800000000,
  deviceId: 'iphone-device',
  deviceName: '邵芳的 iPhone',
  playlists: [
    {
      id: '11111111-2222-3333-4444-555555555555',
      name: '手机上的通勤歌单',
      createdAt: 1795000000000,
      updatedAt: 1795800000000,
      songs: [
        {
          id: 186016,
          name: '晴天',
          artists: '周杰伦',
          album: '叶惠美',
          coverURL: '',
          duration: 269,
          source: 'netease',
          fee: 1
        },
        {
          id: 999,
          name: '手机播放的测试曲',
          artists: '测试歌手',
          album: '测试专辑',
          coverURL: '',
          duration: 200,
          source: 'netease',
          fee: 0
        }
      ]
    }
  ],
  tombstones: [],
  playback: {
    song: {
      id: 186016,
      name: '晴天',
      artists: '周杰伦',
      album: '叶惠美',
      coverURL: '',
      duration: 269,
      source: 'netease',
      fee: 1
    },
    position: 42.5,
    duration: 269,
    isPlaying: false,
    playMode: 'sequential',
    updatedAt: 1795800100000,
    deviceId: 'iphone-device'
  },
  devices: {
    'iphone-device': { name: '邵芳的 iPhone', lastSyncAt: 1795800100000 }
  }
};

let file = JSON.stringify(initial);
let etag = '"mock-1"';
let putCount = 0;

const server = http.createServer((req, res) => {
  if (req.method === 'PROPFIND') { res.writeHead(207); return res.end(); }
  if (req.method === 'MKCOL') { res.writeHead(201); return res.end(); }
  if (req.method === 'GET') {
    if (!file) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { ETag: etag, 'Content-Type': 'application/json' });
    return res.end(file);
  }
  if (req.method === 'PUT') {
    if (req.headers['if-match'] && req.headers['if-match'] !== etag) {
      res.writeHead(412); return res.end();
    }
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      file = body;
      putCount += 1;
      etag = '"mock-' + (putCount + 1) + '"';
      fs.writeFileSync('mock-remote.json', body, 'utf8');
      res.writeHead(201, { ETag: etag });
      res.end();
    });
    return;
  }
  res.writeHead(405); res.end();
});

server.listen(17999, '127.0.0.1', () => console.log('mock webdav on 17999'));
