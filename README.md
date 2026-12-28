# Núcleo Eterno

![El Núcleo, con la oleada encima del héroe](public/landing/hero-1280.jpg)

Supervivencia de héroes en tiempo real, en el navegador. Sesenta oleadas bajan a por tu
Núcleo; aguántalas con uno de los cuatro héroes mientras saboteas al rival. Se juega solo
o en línea (1v1, 2v2 y 3v3), sin descargas y sin cuenta.

## Cómo se juega

- Tu Núcleo tiene **12 vidas** y cada monstruo que llega se lleva una.
- La oleada siguiente sale cuando se acaba el descanso, estén como estén los anteriores:
  lo que no mates se acumula. Desde la 40 el descanso encoge y desde la 50 bajan Generales.
- Jugando solo, ganas cuando no queda en pie ningún monstruo de la última oleada. En línea
  gana quien aguante más: si los dos pasan la 60, cada oleada es el doble de dura hasta que uno cae.
- En línea también se pelea entre equipos: tus golpes y tus habilidades hacen daño a los
  héroes del otro equipo, y los suyos a ti. A los de tu equipo, nunca.
- Con lo que ganas matando compras objetos, libros y ayudas, o se lo haces pagar al rival:
  refuerzos, frenesí, una élite. Entre una convocatoria y la siguiente hay 15 segundos.
- Al subir de nivel eliges carta: 84 cartas en cuatro ramas (fuego, hielo, rayo y veneno),
  con sus reacciones y 59 evoluciones.

| Héroe | Papel |
| --- | --- |
| **Bulwark** | Tanque y control: obliga a la oleada a pelear con él |
| **Oracle** | Daño de área: relámpagos, escarcha y un meteoro |
| **Talon** | Daño sostenido: atraviesa filas, pone trampas y se aparta |
| **Vesper** | Apoyo y daño sagrado: cura peleando |

A cada héroe se le pueden cambiar los colores antes de entrar.

### Controles

| | |
| --- | --- |
| Clic derecho | Mover o atacar |
| Q W E R | Habilidades |
| A | Atacar en movimiento |
| S | Tienda |
| H | Mantener posición |
| F | Centrar en el héroe |
| Espacio | Pausa |
| Flechas o bordes, y rueda | Mover la cámara y acercarla |

En tableta y móvil se juega con el dedo, en horizontal.

## Ponerlo en marcha

Hace falta Node 22.18 o posterior.

```
npm ci
npm run dev      # para trabajar en él: http://localhost:5173
npm test         # las pruebas
npm run build    # deja la página en dist/
npm start        # sirve la página y las partidas en línea, en el puerto 8787
```

Las partidas en línea necesitan `npm start`, así que hace falta un servidor que ejecute
Node; un alojamiento de páginas estáticas solo sirve para jugar en solitario.

## Desplegarlo en un servidor Linux

Pasos para Ubuntu 22.04 o 24.04 y Debian 12, con un usuario que pueda usar `sudo`. Con 1 GB
de memoria y 2 GB de disco libres basta. Un solo programa sirve la página y las partidas; no
hay base de datos.

Copia los bloques en orden. Donde ponga `juego.midominio.com`, escribe tu dominio. Antes de empezar, lanza `sudo -v` y pon tu
contraseña: si te la pide a mitad de un bloque pegado, se come las líneas siguientes.

### 1. Instalar Node 24 y git

```bash
sudo apt update
sudo apt install -y curl git
curl -fsSL https://deb.nodesource.com/setup_24.x -o nodesource_setup.sh
sudo -E bash nodesource_setup.sh
sudo apt install -y nodejs
node -v
```

El último tiene que decir `v24` y algo más. Con una versión anterior a la 22.18 el servidor
no arranca.

### 2. Descargar el juego y construirlo

El juego funciona con un usuario propio, sin permisos sobre el resto de la máquina:

```bash
sudo useradd --system --create-home --home-dir /opt/nucleo --shell /usr/sbin/nologin nucleo
sudo -H -u nucleo bash
```

Ahora la terminal es de ese usuario. Dentro de ella:

```bash
cd ~
git clone https://github.com/MiguelSeidor/enfos.git juego
cd juego
npm ci --include=dev
npm run build
exit
```

`npm run build` tiene que acabar con `built in` y los segundos que ha tardado. Con `exit` vuelves a tu
usuario.

### 3. Dejarlo encendido

Este bloque crea el servicio: arranca solo con la máquina y se levanta si se cae.

```bash
sudo tee /etc/systemd/system/nucleo-eterno.service > /dev/null <<'EOF'
[Unit]
Description=Nucleo Eterno
After=network-online.target
Wants=network-online.target

[Service]
User=nucleo
WorkingDirectory=/opt/nucleo/juego
Environment=NODE_ENV=production
Environment=PORT=8787
ExecStart=/usr/bin/node server/index.ts
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now nucleo-eterno
sleep 2
curl http://127.0.0.1:8787/health
```

Tiene que contestar `ok`.

### 4. Abrirlo a internet

**Con dominio (recomendado).** Primero, en la web donde compraste el dominio, crea un registro
`A` que apunte a la IP del servidor. Después instala Caddy, que pone el `https` y lo renueva solo:

```bash
sudo apt install -y debian-keyring debian-archive-keyring apt-transport-https curl gnupg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy-stable.list
sudo chmod o+r /usr/share/keyrings/caddy-stable-archive-keyring.gpg /etc/apt/sources.list.d/caddy-stable.list
sudo apt update
sudo apt install -y caddy
```

Dile a qué dominio atiende. Esto sustituye la configuración de Caddy: si ya lo usas para otra
web, añade solo las tres líneas del medio a tu `/etc/caddy/Caddyfile`.

```bash
sudo tee /etc/caddy/Caddyfile > /dev/null <<'EOF'
juego.midominio.com {
    reverse_proxy 127.0.0.1:8787
}
EOF
sudo systemctl reload caddy
```

Y el cortafuegos. La primera línea es la que mantiene abierta tu conexión por SSH; si usas otro
puerto que no sea el 22, pon ese. Cuando pregunte si sigue adelante, responde `y`:

```bash
sudo apt install -y ufw
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

El 8787 no se abre: solo lo usa Caddy desde dentro. Si tu proveedor tiene además un cortafuegos
en su panel, abre ahí también el 80 y el 443. El juego queda en `https://juego.midominio.com`.

**Sin dominio, para una prueba.** Sáltate Caddy, abre el puerto y entra en `http://LA-IP:8787`.
Va sin cifrar:

```bash
sudo apt install -y ufw
sudo ufw allow 22/tcp
sudo ufw allow 8787/tcp
sudo ufw enable
```

<details>
<summary>Si ya usas nginx en lugar de Caddy</summary>

Crea `/etc/nginx/sites-available/nucleo-eterno`:

```nginx
server {
    listen 80;
    server_name juego.midominio.com;

    location / {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }

    location /ws {
        proxy_pass http://127.0.0.1:8787;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Actívalo y pide el certificado:

```bash
sudo ln -s /etc/nginx/sites-available/nucleo-eterno /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d juego.midominio.com
```

Las líneas `Host` y `Upgrade` son obligatorias: sin ellas la página carga, pero las partidas en
línea no conectan.

</details>

### 5. Comprobar que va

1. Abre la dirección en el navegador y pulsa **Jugar**.
2. Elige **Jugar en línea**, crea una sala y entra en ella con el código desde otro ordenador o desde el móvil.

### Actualizar a la última versión

Reiniciar corta las partidas en marcha, así que hazlo cuando no juegue nadie:

```bash
sudo -H -u nucleo bash -c 'cd /opt/nucleo/juego && git pull && npm ci --include=dev && npm run build' && sudo systemctl restart nucleo-eterno
```

Si algo de lo primero falla, no se reinicia. Después, que todos recarguen la página.

### Si algo falla

Lo que dice el servidor, en directo (se sale con Ctrl+C):

```bash
sudo journalctl -u nucleo-eterno -f
```

| Lo que ves | Qué hacer |
| --- | --- |
| `Unknown file extension ".ts"` | Node es antiguo: repite el paso 1 y mira `node -v` |
| `tsc: not found` al construir | Faltan paquetes: `npm ci --include=dev` |
| `Killed` al construir | Falta memoria: añade 2 GB de intercambio (abajo) y repite |
| `EADDRINUSE` | Otro programa usa el 8787: cambia `PORT` en el servicio y el puerto en Caddy |
| La web dice «No está. Si falta todo…» | Falta `npm run build`, o acabó con un error |
| Error 502 | El juego está parado: `sudo systemctl status nucleo-eterno` |
| El navegador avisa del certificado | El dominio aún no apunta al servidor, o el 80 y el 443 están cerrados: `sudo journalctl -u caddy -n 50` |
| Carga, pero en línea no conecta | El proxy no pasa `Host` o `Upgrade`: usa la configuración de arriba |
| «Versión del juego distinta…» | Recargar la página |

Memoria de intercambio, si hizo falta:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### Ajustes

Se añaden al servicio como más líneas `Environment=`. Después,
`sudo systemctl daemon-reload && sudo systemctl restart nucleo-eterno`.

| Variable | Para qué | Si no se pone |
| --- | --- | --- |
| `PORT` | El puerto | 8787 |
| `MAX_CLIENTS` | Conexiones a la vez en total; `0` quita el límite | 1000 |
| `MAX_PER_IP` | Conexiones a la vez desde una misma dirección; `0` quita el límite | 40 |
| `ALLOWED_ORIGINS` | Otras webs desde las que se puede jugar contra este servidor, separadas por comas | Solo la suya |

Las salas viven en la memoria del programa: enciende una sola copia.

## Cómo está hecho

TypeScript, Three.js y Vite. La partida se calcula en el ordenador de cada jugador, siempre
con el mismo resultado; el servidor reparte las órdenes y comprueba que todos coinciden.

| Carpeta | Qué hay |
| --- | --- |
| `src/gameplay`, `src/economy` | Las reglas: héroes, oleadas, cartas y tienda |
| `src/render`, `src/units`, `src/vfx`, `src/world` | Lo que se ve |
| `src/audio` | Música y sonidos, generados en directo |
| `src/ui`, `src/landing` | Pantallas y portada |
| `src/net`, `server` | Partidas en línea |
| `tests`, `tools/partidas` | Pruebas y partidas simuladas |
