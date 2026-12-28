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

Las partidas en línea necesitan `npm start`, así que hace falta un alojamiento que ejecute
Node; uno de páginas estáticas solo sirve para jugar en solitario. El puerto se cambia con
la variable `PORT`, y con `ALLOWED_ORIGINS` se dice desde qué páginas se admite conectar.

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
