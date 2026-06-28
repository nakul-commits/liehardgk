const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: { origin: "*", methods: ["GET", "POST"] }
});

app.use(express.static(__dirname));

app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

const rooms = {};

function generateRoomCode() {
    return String(Math.floor(1000 + Math.random() * 9000));
}

io.on('connection', (socket) => {
    console.log('Player connected:', socket.id);

    socket.on('createRoom', (data) => {
        const playerName = data.playerName || 'Anonymous';
        const maxPlayers = data.maxPlayers || 6;
        const isPublic = data.isPublic !== undefined ? data.isPublic : true;
        const roomCode = generateRoomCode();

        rooms[roomCode] = {
            players: [{ id: socket.id, name: playerName }],
            maxPlayers: Math.min(maxPlayers, 12),
            isPublic: isPublic,
            storyteller: socket.id,
            statements: ['', '', ''],
            lieIndex: null,
            votes: {},
            round: 0,
            phase: 'lobby',
            scores: {},
            roundHistory: [],
            chatHistory: [],
            ticTacToe: null
        };

        socket.join(roomCode);
        socket.emit('roomCreated', { roomCode });
        io.to(roomCode).emit('updateRoom', rooms[roomCode]);

        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: `${playerName} created a ${isPublic ? 'PUBLIC' : 'PRIVATE'} room (Max: ${rooms[roomCode].maxPlayers} players)`,
            timestamp: new Date().toISOString()
        });
    });

    socket.on('randomJoin', (data) => {
        const playerName = data.playerName || 'Anonymous';

        // Find first available PUBLIC room
        let foundRoom = null;
        let foundCode = null;

        for (const [roomCode, room] of Object.entries(rooms)) {
            if (room.isPublic && room.phase === 'lobby' && room.players.length < room.maxPlayers) {
                foundRoom = room;
                foundCode = roomCode;
                break;
            }
        }

        if (!foundRoom) {
            socket.emit('error', { message: 'No public rooms available! Create one!' });
            return;
        }

        // Check if name exists
        if (foundRoom.players.some(p => p.name.toLowerCase() === playerName.toLowerCase())) {
            socket.emit('error', { message: 'Name already taken in that room!' });
            return;
        }

        foundRoom.players.push({ id: socket.id, name: playerName });
        socket.join(foundCode);
        socket.emit('roomJoined', { roomCode: foundCode });
        io.to(foundCode).emit('updateRoom', foundRoom);

        io.to(foundCode).emit('newMessage', {
            type: 'system',
            message: `${playerName} joined the game (Random Join)`,
            timestamp: new Date().toISOString()
        });
    });

    socket.on('joinRoom', (data) => {
        const roomCode = data.roomCode;
        const playerName = data.playerName || 'Anonymous';

        if (!rooms[roomCode]) {
            socket.emit('error', { message: 'Room not found!' });
            return;
        }

        const room = rooms[roomCode];

        if (room.phase !== 'lobby') {
            socket.emit('error', { message: 'Game already started!' });
            return;
        }

        if (room.players.length >= room.maxPlayers) {
            socket.emit('error', { message: 'Room is full!' });
            return;
        }

        if (room.players.some(p => p.name.toLowerCase() === playerName.toLowerCase())) {
            socket.emit('error', { message: 'Name already taken!' });
            return;
        }

        room.players.push({ id: socket.id, name: playerName });
        socket.join(roomCode);
        io.to(roomCode).emit('updateRoom', room);

        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: `${playerName} joined the game`,
            timestamp: new Date().toISOString()
        });
    });

    socket.on('sendMessage', (data) => {
        const roomCode = data.roomCode;
        const message = data.message.trim();

        if (!message) return;

        const room = rooms[roomCode];
        if (!room) return;

        const player = room.players.find(p => p.id === socket.id);
        const playerName = player ? player.name : 'Unknown';

        const chatEntry = {
            type: 'player',
            player: playerName,
            message: message,
            timestamp: new Date().toISOString()
        };

        room.chatHistory.push(chatEntry);
        if (room.chatHistory.length > 100) {
            room.chatHistory = room.chatHistory.slice(-100);
        }

        io.to(roomCode).emit('newMessage', chatEntry);
    });

    socket.on('startGame', (data) => {
        const roomCode = data.roomCode;
        const room = rooms[roomCode];

        if (!room) return;

        if (room.players.length < 3) {
            socket.emit('error', { message: 'Need at least 3 players!' });
            return;
        }

        room.players.forEach(p => {
            room.scores[p.id] = 0;
        });

        room.phase = 'submitting';
        room.storyteller = room.players[0].id;
        io.to(roomCode).emit('updateRoom', room);

        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: `Game started! ${room.players[0].name} is the storyteller`,
            timestamp: new Date().toISOString()
        });
    });

    socket.on('submitStatements', (data) => {
        const roomCode = data.roomCode;
        const statements = data.statements || ['', '', ''];
        const lieIndex = data.lieIndex;

        const room = rooms[roomCode];
        if (!room) return;

        if (room.storyteller !== socket.id) {
            socket.emit('error', { message: 'Only the storyteller can submit!' });
            return;
        }

        if (statements.some(s => s.trim() === '')) {
            socket.emit('error', { message: 'All statements must be filled!' });
            return;
        }

        if (lieIndex === null || lieIndex === undefined || ![0, 1, 2].includes(lieIndex)) {
            socket.emit('error', { message: 'Please select which statement is the lie!' });
            return;
        }

        room.statements = statements;
        room.lieIndex = lieIndex;
        room.phase = 'voting';
        room.votes = {};
        room.ticTacToe = null;
        io.to(roomCode).emit('updateRoom', room);

        const storyteller = room.players.find(p => p.id === room.storyteller);
        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: `${storyteller ? storyteller.name : 'Unknown'} submitted their statements! Time to vote!`,
            timestamp: new Date().toISOString()
        });
    });

    socket.on('vote', (data) => {
        const roomCode = data.roomCode;
        const voteIndex = data.voteIndex;

        const room = rooms[roomCode];
        if (!room) return;

        if (room.phase !== 'voting') return;

        if (room.storyteller === socket.id) {
            socket.emit('error', { message: 'Storyteller cannot vote!' });
            return;
        }

        if (room.votes[socket.id] !== undefined) return;

        room.votes[socket.id] = voteIndex;

        const voter = room.players.find(p => p.id === socket.id);
        const voters = room.players.filter(p => p.id !== room.storyteller);

        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: `${voter ? voter.name : 'Unknown'} cast their vote! (${Object.keys(room.votes).length}/${voters.length})`,
            timestamp: new Date().toISOString()
        });

        io.to(roomCode).emit('updateRoom', room);

        if (Object.keys(room.votes).length === voters.length) {
            let correctVotes = 0;
            for (const [voterId, vote] of Object.entries(room.votes)) {
                if (vote === room.lieIndex) {
                    correctVotes++;
                    room.scores[voterId] = (room.scores[voterId] || 0) + 10;
                }
            }

            const fooled = voters.length - correctVotes;
            const storytellerPoints = fooled * 5;
            room.scores[room.storyteller] = (room.scores[room.storyteller] || 0) + storytellerPoints;

            room.roundHistory.push({
                round: room.round + 1,
                storyteller: room.storyteller,
                statements: room.statements,
                lieIndex: room.lieIndex,
                votes: { ...room.votes },
                correctVotes: correctVotes,
                fooled: fooled
            });

            room.phase = 'results';
            room.ticTacToe = null;
            io.to(roomCode).emit('updateRoom', room);

            io.to(roomCode).emit('newMessage', {
                type: 'system',
                message: `Round complete! ${correctVotes} players spotted the lie!`,
                timestamp: new Date().toISOString()
            });
        }
    });

    socket.on('nextRound', (data) => {
        const roomCode = data.roomCode;
        const room = rooms[roomCode];

        if (!room) return;

        const totalPlayers = room.players.length;
        const maxRounds = totalPlayers > 5 ? 6 : totalPlayers;

        if (room.round >= maxRounds) {
            room.phase = 'gameover';
            room.ticTacToe = null;
            io.to(roomCode).emit('updateRoom', room);

            let winnerId = null;
            let maxScore = -Infinity;
            for (const [id, score] of Object.entries(room.scores)) {
                if (score > maxScore) {
                    maxScore = score;
                    winnerId = id;
                }
            }

            const winner = room.players.find(p => p.id === winnerId);
            io.to(roomCode).emit('newMessage', {
                type: 'system',
                message: `🏆 GAME OVER! ${winner ? winner.name : 'Unknown'} wins with ${maxScore} points!`,
                timestamp: new Date().toISOString()
            });
            return;
        }

        room.round += 1;
        room.phase = 'submitting';
        room.statements = ['', '', ''];
        room.lieIndex = null;
        room.votes = {};
        room.ticTacToe = null;

        const currentIndex = room.players.findIndex(p => p.id === room.storyteller);
        const nextIndex = (currentIndex + 1) % room.players.length;
        room.storyteller = room.players[nextIndex].id;

        io.to(roomCode).emit('updateRoom', room);

        const storyteller = room.players.find(p => p.id === room.storyteller);
        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: `Round ${room.round}! ${storyteller ? storyteller.name : 'Unknown'} is the storyteller`,
            timestamp: new Date().toISOString()
        });
    });

    socket.on('playAgain', (data) => {
        const roomCode = data.roomCode;
        const room = rooms[roomCode];

        if (!room) return;

        room.phase = 'lobby';
        room.statements = ['', '', ''];
        room.lieIndex = null;
        room.votes = {};
        room.round = 0;
        room.scores = {};
        room.roundHistory = [];
        room.storyteller = room.players[0] ? room.players[0].id : null;
        room.ticTacToe = null;

        io.to(roomCode).emit('updateRoom', room);

        io.to(roomCode).emit('newMessage', {
            type: 'system',
            message: 'Game reset! Ready for another round?',
            timestamp: new Date().toISOString()
        });
    });

    socket.on('newGame', (data) => {
        const roomCode = data.roomCode;
        const room = rooms[roomCode];

        if (!room) return;

        const host = room.players[0] || null;
        const maxPlayers = room.maxPlayers || 6;
        const isPublic = room.isPublic !== undefined ? room.isPublic : true;

        rooms[roomCode] = {
            players: host ? [{ id: host.id, name: host.name }] : [],
            maxPlayers: maxPlayers,
            isPublic: isPublic,
            storyteller: host ? host.id : null,
            statements: ['', '', ''],
            lieIndex: null,
            votes: {},
            round: 0,
            phase: 'lobby',
            scores: {},
            roundHistory: [],
            chatHistory: [],
            ticTacToe: null
        };

        if (host) {
            io.to(roomCode).emit('updateRoom', rooms[roomCode]);
            io.to(roomCode).emit('newMessage', {
                type: 'system',
                message: 'New game created! Invite your friends!',
                timestamp: new Date().toISOString()
            });
        }
    });

    socket.on('disconnect', () => {
        console.log('Player disconnected:', socket.id);

        for (const [roomCode, room] of Object.entries(rooms)) {
            const playerIndex = room.players.findIndex(p => p.id === socket.id);
            if (playerIndex !== -1) {
                const player = room.players[playerIndex];
                room.players.splice(playerIndex, 1);

                io.to(roomCode).emit('newMessage', {
                    type: 'system',
                    message: `${player.name} left the game`,
                    timestamp: new Date().toISOString()
                });

                if (room.players.length === 0) {
                    delete rooms[roomCode];
                } else {
                    if (room.storyteller === socket.id) {
                        room.storyteller = room.players[0] ? room.players[0].id : null;
                    }
                    io.to(roomCode).emit('updateRoom', room);
                }
                break;
            }
        }
    });

    // TIC TAC TOE
    socket.on('ticTacToeMove', (data) => {
        const roomCode = data.roomCode;
        const index = data.index;
        const room = rooms[roomCode];

        if (!room) return;
        if (!room.ticTacToe) {
            room.ticTacToe = { board: Array(9).fill(null), player: 'X', gameOver: false };
        }

        const game = room.ticTacToe;
        if (game.gameOver) return;
        if (game.board[index] !== null) return;
        if (game.player !== 'X') return;

        game.board[index] = 'X';
        game.player = 'O';

        if (checkTicTacToeWin(game.board, 'X')) {
            game.gameOver = true;
            io.to(roomCode).emit('ticTacToeUpdate', game);
            return;
        }

        if (game.board.every(c => c !== null)) {
            game.gameOver = true;
            io.to(roomCode).emit('ticTacToeUpdate', game);
            return;
        }

        io.to(roomCode).emit('ticTacToeUpdate', game);

        setTimeout(() => {
            if (!rooms[roomCode]) return;
            const room2 = rooms[roomCode];
            if (!room2.ticTacToe) return;
            const game2 = room2.ticTacToe;
            if (game2.gameOver) return;
            if (game2.player !== 'O') return;

            const botMove = getMediumBotMove(game2.board);
            if (botMove === null) return;

            game2.board[botMove] = 'O';
            game2.player = 'X';

            if (checkTicTacToeWin(game2.board, 'O')) {
                game2.gameOver = true;
            } else if (game2.board.every(c => c !== null)) {
                game2.gameOver = true;
            }

            io.to(roomCode).emit('ticTacToeUpdate', game2);
        }, 300);
    });

    socket.on('resetTicTacToe', (data) => {
        const roomCode = data.roomCode;
        const room = rooms[roomCode];
        if (!room) return;
        room.ticTacToe = { board: Array(9).fill(null), player: 'X', gameOver: false };
        io.to(roomCode).emit('ticTacToeUpdate', room.ticTacToe);
    });
});

function checkTicTacToeWin(board, player) {
    const wins = [
        [0,1,2], [3,4,5], [6,7,8],
        [0,3,6], [1,4,7], [2,5,8],
        [0,4,8], [2,4,6]
    ];
    return wins.some(w => w.every(i => board[i] === player));
}

function getMediumBotMove(board) {
    for (let i = 0; i < 9; i++) {
        if (board[i] === null) {
            const test = [...board];
            test[i] = 'O';
            if (checkTicTacToeWin(test, 'O')) return i;
        }
    }

    for (let i = 0; i < 9; i++) {
        if (board[i] === null) {
            const test = [...board];
            test[i] = 'X';
            if (checkTicTacToeWin(test, 'X')) return i;
        }
    }

    if (board[4] === null) return 4;

    const corners = [0, 2, 6, 8];
    const availableCorners = corners.filter(i => board[i] === null);
    if (availableCorners.length > 0) {
        return availableCorners[Math.floor(Math.random() * availableCorners.length)];
    }

    const sides = [1, 3, 5, 7];
    const availableSides = sides.filter(i => board[i] === null);
    if (availableSides.length > 0) {
        return availableSides[Math.floor(Math.random() * availableSides.length)];
    }

    return null;
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});