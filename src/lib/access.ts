import type { Tenant, User } from "@/payload-types";
import { getUserTenantIDs } from "@payloadcms/plugin-multi-tenant/utilities";
import type { AccessArgs, ClientUser } from "payload";

export const isSuperAdmin = (user: User | ClientUser | null) => {
  return Boolean(user?.roles?.includes("super-admin"));
};

// A seller is a user whose tenant is verified by Stripe
export const isSeller = (user: User | ClientUser | null) => {
  const tenant = user?.tenants?.[0]?.tenant as Tenant | undefined;

  return Boolean(tenant?.stripeDetailsSubmitted);
};

// Decides who can open a file (/api/media/file/...)
export const canOpenFile = async ({ req, data }: AccessArgs) => {
  if (isSuperAdmin(req.user)) return true;

  const mediaData = await req.payload.find({
    collection: "media",
    depth: 0, // file.tenant is going to be a string (tenant ID)
    limit: 1,
    pagination: false,
    where: {
      filename: {
        equals: data?.filename,
      },
    },
  });

  const file = mediaData.docs[0];
  if (!file?.tenant) return false;

  // 1. The tenant that owns the file
  const tenantId = file.tenant as string;
  if (getUserTenantIDs<string>(req.user).includes(tenantId)) return true;

  const [tenant, productsData] = await Promise.all([
    req.payload.findByID({
      collection: "tenants",
      id: tenantId,
      depth: 0,
      disableErrors: true,
    }),
    req.payload.find({
      collection: "products",
      depth: 0,
      pagination: false,
      where: {
        tenant: {
          equals: tenantId,
        },
      },
      select: {
        image: true,
        cover: true,
        description: true,
        content: true,
      },
    }),
  ]);

  const products = productsData.docs;
  const isUsedIn = (value: unknown) =>
    Boolean(JSON.stringify(value)?.includes(file.id));

  // 2. Everyone, if the file is used in a public place
  const isPublic =
    isUsedIn(tenant?.image) ||
    products.some((product) =>
      isUsedIn([product.image, product.cover, product.description]),
    );
  if (isPublic) return true;

  // 3. Customers who bought a product with this file in its content
  const purchasable = products.filter((product) => isUsedIn(product.content));
  if (!req.user || purchasable.length === 0) return false;

  const ordersData = await req.payload.count({
    collection: "orders",
    where: {
      and: [
        {
          user: {
            equals: req.user.id,
          },
        },
        {
          product: {
            in: purchasable.map((product) => product.id),
          },
        },
      ],
    },
  });

  return ordersData.totalDocs > 0;
};