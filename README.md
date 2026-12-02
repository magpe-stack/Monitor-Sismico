# Monitor de Atividade Sísmica (PWA)

HTML, CSS e JavaScript puros, sem etapa de build. Dados: feeds GeoJSON e API FDSN do USGS.
Informativo: não substitui Defesa Civil nem sistemas oficiais de alerta.

## Estrutura
| Arquivo | Função |
|---|---|
| `index.html`, `styles.css` | Interface mobile-first |
| `js/core.js` | Feeds, deduplicação por `ids`, Haversine, IndexedDB, alertas (usado pela página, pelo SW e pelo servidor) |
| `js/app.js` | Lista, mapa, filtros, detalhes, compartilhamento, localização, polling |
| `js/pwa.js` | Atualização do SW, instalação, notificações, push, wake lock, sync |
| `sw.js` | Cache do app shell, background/periodic sync, push, clique na notificação |
| `manifest.json`, `icons/` | Instalação, atalhos, share target |
| `config.js` | URL e chave pública do push (vazio = desativado) |
| `server/` | Servidor opcional de Web Push |
| `tools/serve.mjs` | Servidor local |

## Sismógrafo (aba "Sensor")
`js/sismografo-core.js` filtra e detecta; `js/sismografo.js` lê o `DeviceMotionEvent`.
- Calibra por cerca de 12 s com o celular parado e registra quando a média de 0,5 s passa de 4, 6 ou 10 vezes o ruído medido (mínimo 0,05 m/s²).
- Guarda 10 registros no aparelho (até 5 s antes do disparo, no máximo 60 s depois) e exporta CSV.
- Não mede magnitude nem intensidade, não confirma terremoto e não envia dados. Os sensores de celular só percebem tremores relativamente fortes ou próximos e não são calibrados.
- Só funciona com o app visível; exige HTTPS ou localhost.
- Teste: apoie o celular numa mesa, espere "Monitorando" e dê batidas leves no móvel.

## Rodar e publicar
- Local (Node 20+): `node tools/serve.mjs` e abra http://localhost:8080
- Publicar: envie os arquivos a GitHub Pages, Cloudflare Pages ou Netlify (HTTPS). Caminhos são relativos, então subpastas funcionam.
- **A cada publicação, incremente `VERSION` em `sw.js`**; sem isso os clientes continuam com os arquivos em cache.
- Leaflet 1.9.4 vem do unpkg (com verificação de integridade) e é guardado pelo SW.

## Como os dados funcionam
- O feed é escolhido por período e magnitude (`all`, `1.0`, `2.5`, `4.5`). 30 dias com magnitudes baixas pesa vários MB.
- Atualização a cada 3 min com o app visível, mais botão manual.
- Cada coleta substitui o snapshot daquele feed (revisões e remoções do USGS são refletidas).
- Sem rede, aparece o último snapshot salvo, com horário e aviso. A janela de tempo é contada a partir da geração dele.
- A busca por local usa o texto do USGS, em inglês.
- `tsunami = 1` indica grande evento em região oceânica; **não confirma tsunami**.
- Link ou notificação de evento fora do feed atual consulta `/fdsnws/event/1/query?eventid=`.

## Testar no Chrome
1. DevTools → Application → **Manifest**: nome, ícones, atalhos, instalabilidade (janela anônima não instala).
2. Application → **Service workers**: estado "activated". Para testar atualização, mude `VERSION`, recarregue e toque em "Atualizar app".
3. Application → **Storage → IndexedDB → monitor-sismico**: snapshots e IDs já alertados.
4. Network → **Offline** e recarregue: lista salva com aviso. Em uma instalação sem snapshot, nada é exibido.
5. Application → **Background services**: dispare Sync `refresh-quakes` e Periodic Sync `quake-check`.
6. Android: ative a depuração USB, abra `chrome://inspect/#devices` no computador, configure Port forwarding `8080 → localhost:8080` e abra `http://localhost:8080` no celular. Para instalação definitiva, use a hospedagem HTTPS.

## Web Push (opcional, app fechado)
```
node server/gerar-vapid.mjs
VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... VAPID_SUBJECT=mailto:voce@seudominio \
ALLOWED_ORIGIN=https://seu-usuario.github.io node server/push-server.mjs
```
- Hospede a pasta inteira (o servidor usa `js/core.js`) em um serviço sempre ligado, com disco persistente e HTTPS à frente (proxy reverso ou o da própria plataforma). Páginas estáticas não executam o servidor.
- `ALLOWED_ORIGIN` é só a origem, sem caminho. Preencha `config.js` com a URL do servidor e a chave pública; incremente `VERSION`.
- O servidor consulta o feed M≥2,5 de 24 h a cada 2 min. Há atraso do USGS e da entrega: **não é alerta antecipado**.
- Guarde a chave privada em segredo; `server/data.json` contém as inscrições e não deve ser publicado.
- É um servidor mínimo: sem autenticação de usuários nem limite de requisições (use o do proxy).

## O que funciona com o app aberto ou fechado
| Recurso | Aberto | Fechado |
|---|---|---|
| Alertas locais | Sim | Não |
| Periodic Background Sync | n/a | Eventual: só Chromium, app instalado e com engajamento; o navegador decide quando |
| Background Sync | n/a | Uma nova tentativa quando a rede volta, após falha |
| Web Push com servidor | Sim | Sim, sujeito a economia de bateria e restrições do fabricante |

## Limitações reais
- Service Worker, notificações, localização, wake lock e push exigem HTTPS (ou localhost).
- Em segundo plano, o Chrome atrasa ou congela temporizadores.
- **Badging:** não suportado no Chrome Android (o sistema mostra um ponto quando há notificação).
- **iOS/Safari:** sem `beforeinstallprompt`, periodic sync, Background Sync ou share target; instalação manual pela Tela de Início; push só no app instalado (iOS 16.4+).
- **Share target:** só com o PWA instalado, em plataformas compatíveis; aceita links de eventos do USGS.
- **Atalhos** aparecem ao manter o ícone pressionado, conforme o sistema.
- **Mapa offline:** a política do OpenStreetMap proíbe; offline pode não haver fundo. Os tiles públicos também não servem para tráfego alto: nesse caso, contrate um provedor.
- O sistema pode apagar o armazenamento local em falta de espaço.
- A distância é a do arco na superfície, não a distância até o hipocentro.
