import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';

@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let message: string | string[] = 'Erro interno do servidor';
    // Campos extra da resposta da exceção (ex.: { error: 'Bad Request' }),
    // para o frontend conseguir interpretar os erros de validação.
    let extra: Record<string, unknown> = {};
    // Resposta crua da exceção (ValidationPipe inclui aqui a lista de erros),
    // usada para log e para diagnosticar o campo que falhou.
    let exceptionResponse: unknown;

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      exceptionResponse = exception.getResponse();

      if (typeof exceptionResponse === 'string') {
        message = exceptionResponse;
      } else if (typeof exceptionResponse === 'object' && exceptionResponse !== null) {
        const {
          statusCode: _statusCode,
          message: responseMessage,
          stack: _stack,
          ...rest
        } = exceptionResponse as Record<string, any>;
        message = responseMessage || exception.message;
        extra = rest;
      }
    }

    // Log detalhado apenas no server, incluindo o payload real da exceção
    // (ex.: campos que falharam a validação do ValidationPipe).
    const responseDetail =
      exceptionResponse !== undefined
        ? ` | Response: ${JSON.stringify(exceptionResponse)}`
        : '';
    this.logger.error(
      `[${request.method}] ${request.url} - Status: ${status}${responseDetail}`,
      exception instanceof Error ? exception.stack : 'Unknown error',
    );

    // Segurança: Nunca expor stack trace ou detalhes internos ao cliente
    const errorResponse = {
      ...extra,
      // Expõe os erros reais do ValidationPipe (campos inválidos/extras).
      // Nunca para erros 500, onde os detalhes internos ficam só no log.
      ...(exceptionResponse !== undefined && status < 500
        ? { details: exceptionResponse }
        : {}),
      statusCode: status,
      message: Array.isArray(message) ? message : [message],
      timestamp: new Date().toISOString(),
      path: request.url,
      // NUNCA incluir stack trace, database errors ou detalhes internos
    };

    // Para erros 500, retornar mensagem genérica
    if (status === HttpStatus.INTERNAL_SERVER_ERROR) {
      errorResponse.message = ['Erro interno do servidor. Tente novamente mais tarde.'];
    }

    response.status(status).json(errorResponse);
  }
}
