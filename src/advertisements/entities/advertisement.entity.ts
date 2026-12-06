import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
} from 'typeorm';

@Entity('advertisements')
export class Advertisement {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  store_id: string;

  // UUID no schema de produção; tolera ID numérico (schema.sql usa SERIAL).
  @Column({ type: 'int' })
  ad_plan_id: string | number;

  @Column({ type: 'uuid', nullable: true })
  product_id: string;

  @Column({ type: 'varchar', length: 1500 })
  title: string;

  @Column({ type: 'text' })
  media_url: string;

  @Column({ type: 'text', nullable: true })
  target_url: string;

  @Column({ type: 'timestamptz' })
  start_date: Date;

  @Column({ type: 'timestamptz' })
  end_date: Date;

  @Column({ type: 'int', default: 0 })
  impressions_count: number;

  @Column({ type: 'int', default: 0 })
  clicks_count: number;

  @Column({
    type: 'varchar',
    length: 230,
    default: 'pending_approval',
  })
  status: string;

  @CreateDateColumn({ type: 'timestamptz' })
  created_at: Date;

  // Reels estilo TikTok
  @Column({ type: 'boolean', default: false })
  is_reels: boolean;

  @Column({ type: 'int', default: 0 })
  likes_count: number;

  @Column({ type: 'int', default: 0 })
  comments_count: number;

  @Column({ type: 'int', default: 0 })
  saves_count: number;

  @Column({ type: 'int', default: 0 })
  shares_count: number;

  // Relations
  @ManyToOne('Store', (store: any) => store.advertisements, {
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'store_id' })
  store: any;

  @ManyToOne('AdPricingPlan', (plan: any) => plan.advertisements, {
    onDelete: 'RESTRICT',
  })
  @JoinColumn({ name: 'ad_plan_id' })
  ad_plan: any;

  @ManyToOne('Product', { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'product_id' })
  product: any;

  @OneToMany('AdPayment', (payment: any) => payment.ad)
  payments: any[];
}