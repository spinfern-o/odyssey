import { asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { customers, menuItems, restaurants } from '../db/schema';
import { DomainError } from './errors';
import type { CreateCustomer, Customer, MenuItem, Restaurant } from './schemas';
import type { TenantContext } from './tenant';

// Column maps match the public projections in schemas.ts; customers never select phone.
export const menuItemColumns = {
  id: menuItems.id,
  name: menuItems.name,
  description: menuItems.description,
  priceCents: menuItems.priceCents,
  available: menuItems.available,
  version: menuItems.version,
};
const customerColumns = { id: customers.id, name: customers.name, notes: customers.notes };

export async function getRestaurant(db: Db, ctx: TenantContext): Promise<Restaurant> {
  const [row] = await db
    .select({ id: restaurants.id, name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.id, ctx.restaurantId));
  if (!row) throw new DomainError('NOT_FOUND', 'Restaurant not found');
  return row;
}

export async function listMenu(db: Db, ctx: TenantContext): Promise<MenuItem[]> {
  return db
    .select(menuItemColumns)
    .from(menuItems)
    .where(eq(menuItems.restaurantId, ctx.restaurantId))
    .orderBy(asc(menuItems.name), asc(menuItems.id));
}

export async function listCustomers(db: Db, ctx: TenantContext): Promise<Customer[]> {
  return db
    .select(customerColumns)
    .from(customers)
    .where(eq(customers.restaurantId, ctx.restaurantId))
    .orderBy(asc(customers.name), asc(customers.id));
}

export async function createCustomer(db: Db, ctx: TenantContext, input: CreateCustomer): Promise<Customer> {
  const [row] = await db
    .insert(customers)
    .values({ ...input, restaurantId: ctx.restaurantId })
    .returning(customerColumns);
  if (!row) throw new DomainError('INTERNAL', 'Customer insert returned no row');
  return row;
}
