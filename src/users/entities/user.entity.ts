import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  OneToMany,
  Index,
} from 'typeorm';
import { Exclude } from 'class-transformer';

@Entity('users')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Index({ unique: true })
  @Column({ type: 'varchar', length: 150 })
  email: string;

  @Exclude()
  @Column({ type: 'varchar', length: 255, nullable: true })
  password_hash: string | null;

  /**
   * ID do utilizador na conta Google (o `sub` do ID Token nativo).
   * Nulo para contas criadas por email/senha ou ligadas só à Apple.
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 100, nullable: true })
  google_id: string | null;

  /**
   * ID do utilizador na conta Apple (o `sub` do ID Token nativo).
   * Preenchido quando a autenticação Apple for ativada.
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 100, nullable: true })
  apple_id: string | null;

  /**
   * Único entre utilizadores (login por telefone). Vários NULLs são permitidos
   * (ver migration 1700000000003) para contas registadas sem telefone.
   */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 20, nullable: true })
  phone: string;

  @Column({ type: 'text', nullable: true })
  avatar_url: string | null;

  @Column({ type: 'text', nullable: true })
  document_url: string;

  @Index()
  @Column({
    type: 'varchar',
    length: 20,
    enum: ['customer', 'seller', 'admin'],
  })
  user_type: string;

  @Column({ type: 'boolean', default: false })
  is_email_verified: boolean;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  // Relations - all use string refs to avoid circular deps in ESM
  @OneToMany('UserOtp', (otp: any) => otp.user)
  otps: any[];

  @OneToMany('CustomerPasswordReset', (reset: any) => reset.user)
  password_resets: any[];

  @OneToMany('FailedLoginAttempt', (attempt: any) => attempt.user)
  failed_login_attempts: any[];

  @OneToMany('Store', (store: any) => store.owner)
  stores: any[];

  @OneToMany('Message', (message: any) => message.sender)
  sent_messages: any[];

  @OneToMany('Order', (order: any) => order.customer)
  orders: any[];

  @OneToMany('Delivery', (delivery: any) => delivery.customer)
  deliveries_as_customer: any[];

  @OneToMany('Delivery', (delivery: any) => delivery.courier)
  deliveries_as_courier: any[];

  @OneToMany('Invoice', (invoice: any) => invoice.customer)
  invoices: any[];

  @OneToMany('StoreAffiliate', (affiliate: any) => affiliate.user)
  store_affiliations: any[];

  @OneToMany('LiveComment', (comment: any) => comment.user)
  live_comments: any[];

  @OneToMany('ServiceQuoteRequest', (quote: any) => quote.customer)
  quote_requests: any[];
}
