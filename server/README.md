# Double Acquire Multiplayer Server

This is the beginning of the real multiplayer server.

## Quick Start (for local network testing)

### Recommended (Windows):
Double-click the batch file from the `double-acquire` folder:
- `run-server.bat`

This will automatically:
- Install dependencies (first time only)
- Start the server in a new window
- Open the game client in your browser

### Manual way:

1. cd into this folder:
   cd server

2. Install dependencies:
   npm install

3. Start the server:
   npm start

4. On the host machine, note your local IP (Windows: `ipconfig` → look for IPv4 under Wi-Fi or Ethernet).

5. On other computers (laptop, etc.), they will eventually connect to:
   ws://YOUR-LOCAL-IP:8080

For now the server is a very basic broadcast hub. We will expand it with:
- Lobby + 6 seat selection
- Name entry + "Stand Up"
- Ready system
- Dealing + First Piece phase (using the corrected determiner rules)
- Full synchronized game state

## Current State
- Accepts WebSocket connections
- Broadcasts messages to other clients
- Ready for us to layer on real lobby + game logic

Run this on the machine that will act as the "host" for your testing sessions.