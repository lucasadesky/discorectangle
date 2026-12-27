# reWild

An original 3D restoration game: take a worn-out city block apart, bring the river, plants and wildlife back.

Built with Vite, TypeScript and three.js.

## Play in the browser (single player)

The built web version is single player. Progress is saved in the browser; Cmd/Ctrl + S saves at once, and
Shift + Cmd/Ctrl + S downloads the world as a file that can be dropped back onto the game.

On a phone or tablet the game detects the touch screen and shows its own controls: a stick to drive, buttons for the
machine, drag to look and pinch to zoom. Adding `?touch` to the address shows that layout on a computer.

## Run it yourself (adds two-player)

Running from this folder turns on the two-player extras: a second copy of the newer machines, split screen on one
keyboard, and LAN play with a second computer.

    npm install
    npm run dev      # this computer only: http://localhost:5183

Press **P** for split screen. Player 2 uses I J K L to drive, Enter to use the machine and O to switch machine.

### LAN play

    npm run host     # also answers other computers on the same network

The host opens http://localhost:5183. The address for the second computer is shown in the bottom-left corner of the
host's screen (for example http://192.168.1.20:5183). The guest joins as player 2 and sees their own view as live
video; their keyboard uses the normal keys (W A S D, Space, Tab, X C, Q E, F, Shift).

Both computers need to be on the same network, and the network has to let devices talk to each other. The host's
computer draws both views. One guest at a time.

## Build

    npm run build    # single-player web version, written to dist/
