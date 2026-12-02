/*
 * Web Push real (com o app fechado) é OPCIONAL e exige o servidor em /server.
 * Deixe vazio para usar só alertas locais. Preencha com a URL HTTPS do seu
 * servidor e com a chave pública VAPID impressa por `node server/gerar-vapid.mjs`.
 */
self.SISMO_CONFIG = {
  pushServerUrl: '',
  vapidPublicKey: ''
};
