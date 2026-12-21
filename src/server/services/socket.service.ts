import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { verifyAccessToken } from '../utils/jwt.js';
import { logger } from '../utils/logger.js';
import { env } from '../config/env.js';

interface AuthenticatedSocket extends Socket {
  user?: {
    userId: string;
    role: string;
    hospitalId: string | null;
    email: string;
  };
}

class SocketService {
  private io: SocketIOServer | null = null;

  /**
   * Initializes Socket.IO attached to the unified HTTP server.
   * Enforces JWT authentication and tenant/user room isolation.
   */
  initialize(httpServer: HttpServer): SocketIOServer {
    if (this.io) {
      return this.io;
    }

    const allowedOrigins =
      env.NODE_ENV === 'production'
        ? [env.CLIENT_URL]
        : [
            env.CLIENT_URL,
            'http://localhost:5173',
            'http://localhost:3000',
            'http://127.0.0.1:5173',
          ];

    this.io = new SocketIOServer(httpServer, {
      cors: {
        origin: allowedOrigins,
        credentials: true,
        methods: ['GET', 'POST'],
      },
      path: '/socket.io',
    });

    // Strict JWT authentication handshake middleware
    this.io.use((socket: AuthenticatedSocket, next) => {
      try {
        const authToken =
          (socket.handshake.auth?.token as string | undefined) ||
          socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '');

        if (!authToken) {
          return next(new Error('AUTHENTICATION_REQUIRED'));
        }

        const payload = verifyAccessToken(authToken);
        socket.user = {
          userId: payload.userId,
          role: payload.role,
          hospitalId: payload.hospitalId || null,
          email: payload.email,
        };
        return next();
      } catch {
        return next(new Error('INVALID_TOKEN'));
      }
    });

    this.io.on('connection', (socket: AuthenticatedSocket) => {
      const user = socket.user;
      if (!user) {
        socket.disconnect(true);
        return;
      }

      // Join private user room
      const userRoom = `user:${user.userId}`;
      socket.join(userRoom);

      // Join hospital-scoped rooms (strictly scoped to authenticated token hospitalId)
      if (user.hospitalId) {
        socket.join(`hospital:${user.hospitalId}`);
        socket.join(`hospital:${user.hospitalId}:role:${user.role}`);
      } else if (user.role === 'SUPER_ADMIN') {
        socket.join('role:SUPER_ADMIN');
      }

      logger.info('Authenticated Socket.IO notification client connected', {
        socketId: socket.id,
        userId: user.userId,
        role: user.role,
        hospitalId: user.hospitalId,
      });

      socket.on('disconnect', (reason) => {
        logger.debug('Socket.IO client disconnected', {
          socketId: socket.id,
          userId: user.userId,
          reason,
        });
      });
    });

    logger.info('Socket.IO real-time notification gateway initialized');
    return this.io;
  }

  /**
   * Emits a real-time notification strictly to a specific authenticated user room.
   */
  emitToUser(recipientUserId: string, event: string, payload: unknown): boolean {
    if (!this.io) {
      return false;
    }
    this.io.to(`user:${recipientUserId}`).emit(event, payload);
    return true;
  }

  /**
   * Emits a real-time event scoped to a specific hospital role (e.g., Pharmacist low-stock alerts).
   */
  emitToHospitalRole(hospitalId: string, role: string, event: string, payload: unknown): boolean {
    if (!this.io) {
      return false;
    }
    this.io.to(`hospital:${hospitalId}:role:${role}`).emit(event, payload);
    return true;
  }

  getStatus(): { initialized: boolean; connectedClients: number } {
    return {
      initialized: Boolean(this.io),
      connectedClients: this.io ? this.io.engine.clientsCount : 0,
    };
  }

  async close(): Promise<void> {
    if (!this.io) {
      return;
    }
    await new Promise<void>((resolve) => {
      this.io?.close(() => {
        this.io = null;
        logger.info('Socket.IO server closed gracefully');
        resolve();
      });
    });
  }
}

export const socketService = new SocketService();
