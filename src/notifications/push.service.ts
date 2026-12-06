import { Injectable, Logger } from '@nestjs/common';
import { SignJWT, importPKCS8 } from 'jose';

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

export interface PushMessage {
  title: string;
  body: string;
  data?: Record<string, string>;
}

/**
 * Envia push via Firebase Cloud Messaging (HTTP v1).
 *
 * Configuração: FCM_SERVICE_ACCOUNT_JSON = conteúdo JSON da service account
 * do Firebase (com project_id, client_email e private_key). Sem esta variável
 * o serviço fica inativo e apenas regista um aviso — o resto da API funciona.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);
  private readonly account: ServiceAccount | null = this.loadAccount();
  private cachedToken: { value: string; expiresAt: number } | null = null;
  private warnedDisabled = false;

  private loadAccount(): ServiceAccount | null {
    const raw = process.env.FCM_SERVICE_ACCOUNT_JSON;
    if (!raw) return null;

    try {
      const parsed = JSON.parse(raw);
      if (!parsed?.project_id || !parsed?.client_email || !parsed?.private_key) {
        throw new Error('project_id, client_email e private_key são obrigatórios');
      }

      return {
        project_id: parsed.project_id,
        client_email: parsed.client_email,
        private_key: String(parsed.private_key).replace(/\\n/g, '\n'),
      };
    } catch (error) {
      this.logger.error(
        `FCM_SERVICE_ACCOUNT_JSON inválido: ${(error as Error).message}`,
      );
      return null;
    }
  }

  get enabled(): boolean {
    return this.account !== null;
  }

  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAt) {
      return this.cachedToken.value;
    }

    const account = this.account!;
    const now = Math.floor(Date.now() / 1000);
    const key = await importPKCS8(account.private_key, 'RS256');

    const assertion = await new SignJWT({
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
    })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(account.client_email)
      .setAudience('https://oauth2.googleapis.com/token')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);

    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }).toString(),
    });

    if (!response.ok) {
      throw new Error(
        `Token OAuth do FCM falhou (${response.status}): ${await response.text()}`,
      );
    }

    const data = (await response.json()) as {
      access_token: string;
      expires_in: number;
    };

    this.cachedToken = {
      value: data.access_token,
      expiresAt: Date.now() + Math.max(60, data.expires_in - 60) * 1000,
    };

    return data.access_token;
  }

  /**
   * Envia a notificação para cada token.
   * Devolve os tokens inválidos/expirados para serem removidos da BD.
   */
  async send(tokens: string[], message: PushMessage): Promise<string[]> {
    if (!this.enabled) {
      if (!this.warnedDisabled) {
        this.logger.warn(
          'Push desativado: defina FCM_SERVICE_ACCOUNT_JSON para ativar as notificações.',
        );
        this.warnedDisabled = true;
      }
      return [];
    }

    if (tokens.length === 0) return [];

    let accessToken: string;
    try {
      accessToken = await this.getAccessToken();
    } catch (error) {
      this.logger.error((error as Error).message);
      return [];
    }

    const invalidTokens: string[] = [];

    await Promise.all(
      tokens.map(async (token) => {
        try {
          const response = await fetch(
            `https://fcm.googleapis.com/v1/projects/${this.account!.project_id}/messages:send`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                message: {
                  token,
                  notification: {
                    title: message.title,
                    body: message.body,
                  },
                  data: message.data,
                },
              }),
            },
          );

          if (response.ok) return;

          const body = await response.text();
          if (
            response.status === 404 ||
            body.includes('UNREGISTERED') ||
            body.includes('INVALID_ARGUMENT')
          ) {
            invalidTokens.push(token);
          }

          this.logger.warn(
            `FCM ${response.status} (${token.slice(0, 12)}…): ${body.slice(0, 200)}`,
          );
        } catch (error) {
          this.logger.warn(`Falha ao enviar push: ${(error as Error).message}`);
        }
      }),
    );

    return invalidTokens;
  }
}
