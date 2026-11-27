'use strict';

/**
 * Thin wrapper over the real Ulanzi Studio WebSocket protocol.
 *
 * Studio launches the plugin main process (4-segment UUID) and sends per-key
 * events whose `context` is `<actionUuid>___<key>___<actionId>`.
 * Image updates use `cmd:"state"` with `statelist[0]`:
 *   type 2 = local path (used here, `./resources/...`), type 1 = data URI,
 *   type 3 = GIF data URI. This file keeps only the subset the deck needs.
 */
const { EventEmitter } = require('node:events');

function decodeContext(context) {
  const [uuid, key, actionid] = String(context || '').split('___');
  return { uuid, key, actionid };
}

function encodeContext(item) {
  return `${item.uuid}___${item.key}___${item.actionid}`;
}

function createStudioLink({ connectWebSocket, pluginId, url }) {
  const emitter = new EventEmitter();
  let client = null;
  let connected = false;
  let defaultKey = '';
  let defaultActionId = '';

  function send(cmd, params) {
    if (!client) return false;
    return client.send(
      JSON.stringify({
        cmd,
        uuid: pluginId,
        key: defaultKey,
        actionid: defaultActionId,
        ...params,
      }),
    );
  }

  function onMessage(text) {
    let message;
    try {
      message = JSON.parse(text);
    } catch (error) {
      return;
    }
    if (!message || (typeof message.code !== 'undefined' && message.cmdType !== 'REQUEST')) return;
    if (!defaultKey && message.uuid === pluginId && message.key) defaultKey = message.key;
    if (!defaultActionId && message.uuid === pluginId && message.actionid) {
      defaultActionId = message.actionid;
    }
    if (typeof message.cmd !== 'string') return;
    send(message.cmd, { code: 0, ...message });
    const items = message.cmd === 'clear' && Array.isArray(message.param) ? message.param : [message];
    for (const item of items) {
      if (item?.uuid && item.key != null && item.actionid) item.context = encodeContext(item);
    }
    emitter.emit('inputTrace', { cmd: message.cmd, uuid: message.uuid, key: message.key, actionid: message.actionid, paramKeys: Object.keys(message.param || {}).slice(0, 10) });
    emitter.emit(message.cmd, message);
  }

  function connect() {
    client = connectWebSocket(url, {
      onOpen() {
        connected = true;
        client.send(JSON.stringify({ code: 0, cmd: 'connected', uuid: pluginId }));
        emitter.emit('connected', {});
      },
      onMessage,
      onClose() {
        connected = false;
        emitter.emit('close', {});
      },
      onError(error) {
        emitter.emit('error', error);
      },
    });
  }

  function setPathIcon(context, relativePath, text = '') {
    if (!connected) return Promise.reject(new Error('Ulanzi Studio is disconnected'));
    const { uuid, key, actionid } = decodeContext(context);
    if (!key || !actionid) return Promise.reject(new Error(`bad context: ${context}`));
    const label = text == null ? '' : String(text);
    const sent = send('state', {
      uuid: pluginId,
      key,
      actionid,
      param: {
        statelist: [
          {
            uuid,
            key,
            actionid,
            type: 2,
            path: relativePath,
            textData: label,
            showtext: label.length > 0,
          },
        ],
      },
    });
    return sent ? Promise.resolve() : Promise.reject(new Error('socket closed'));
  }

  function showAlert(context) {
    const { uuid, key, actionid } = decodeContext(context);
    send('showAlert', { uuid: uuid || pluginId, key, actionid });
  }

  function toast(message) {
    send('toast', { msg: String(message) });
  }

  return {
    connect,
    close: () => client?.close(),
    decodeContext,
    isConnected: () => connected,
    on: (event, listener) => emitter.on(event, listener),
    setWideImage(context, data) {
      const { uuid, key, actionid } = decodeContext(context);
      if (!connected || key !== '3_2' || uuid !== pluginId + '.statuswide' || !actionid) return false;
      return send('state', { key, actionid, param: { statelist: [
        { uuid, key, actionid, type: 1, data, textData: '', showtext: false }
      ] } });
    },
    setPathIcon,
    showAlert,
    toast,
  };
}

module.exports = { createStudioLink, decodeContext, encodeContext };
