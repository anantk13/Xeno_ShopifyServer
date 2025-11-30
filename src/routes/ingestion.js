const express = require('express');
const { query, validationResult } = require('express-validator');
const { PrismaClient } = require('@prisma/client');
const { authenticate } = require('../middleware/auth');
const ShopifyService = require('../services/shopify');

const router = express.Router();
const prisma = new PrismaClient();

// All routes require authentication
router.use(authenticate);

// Helper function to transform Shopify customer data
const transformCustomerData = (shopifyCustomer, tenantId) => {
  return {
    shopifyCustomerId: shopifyCustomer.id.toString(),
    tenantId,
    email: shopifyCustomer.email,
    firstName: shopifyCustomer.first_name,
    lastName: shopifyCustomer.last_name,
    phone: shopifyCustomer.phone,
    totalSpent: parseFloat(shopifyCustomer.total_spent || 0),
    ordersCount: shopifyCustomer.orders_count || 0,
    acceptsMarketing: shopifyCustomer.accepts_marketing || false
  };
};

// Helper function to transform Shopify product data
const transformProductData = (shopifyProduct, tenantId) => {
  // Get the main variant for pricing info
  const mainVariant = shopifyProduct.variants?.[0] || {};
  
  return {
    shopifyProductId: shopifyProduct.id.toString(),
    tenantId,
    title: shopifyProduct.title,
    handle: shopifyProduct.handle,
    vendor: shopifyProduct.vendor,
    productType: shopifyProduct.product_type,
    tags: shopifyProduct.tags ? shopifyProduct.tags.split(',').map(tag => tag.trim()) : [],
    price: mainVariant.price ? parseFloat(mainVariant.price) : null,
    compareAtPrice: mainVariant.compare_at_price ? parseFloat(mainVariant.compare_at_price) : null,
    inventoryQuantity: mainVariant.inventory_quantity || 0,
    status: shopifyProduct.status || 'active'
  };
};

// Helper function to transform Shopify order data
const transformOrderData = (shopifyOrder, tenantId) => {
  return {
    shopifyOrderId: shopifyOrder.id.toString(),
    tenantId,
    orderNumber: shopifyOrder.order_number?.toString() || shopifyOrder.name,
    email: shopifyOrder.email,
    totalPrice: parseFloat(shopifyOrder.total_price),
    subtotalPrice: parseFloat(shopifyOrder.subtotal_price),
    totalTax: parseFloat(shopifyOrder.total_tax || 0),
    currency: shopifyOrder.currency,
    financialStatus: shopifyOrder.financial_status,
    fulfillmentStatus: shopifyOrder.fulfillment_status,
    orderDate: new Date(shopifyOrder.created_at)
  };
};

// Ingest customers from Shopify
router.post('/customers', [
  query('full_sync')
    .optional()
    .isBoolean()
    .withMessage('full_sync must be a boolean')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const fullSync = req.query.full_sync === 'true';
    
    // Initialize Shopify service
    const shopify = new ShopifyService(
      req.tenant.shopifyStoreUrl, 
      req.tenant.shopifyAccessToken
    );

    let customers;
    if (fullSync) {
      // Fetch all customers
      customers = await shopify.fetchAllPages(shopify.getCustomers.bind(shopify), 250);
    } else {
      // Fetch recent customers (last batch)
      customers = await shopify.getCustomers(250);
    }

    console.log(`Fetched ${customers.length} customers from Shopify for tenant ${tenantId}`);

    // Transform and upsert customers
    const results = {
      created: 0,
      updated: 0,
      errors: []
    };

    for (const shopifyCustomer of customers) {
      try {
        const customerData = transformCustomerData(shopifyCustomer, tenantId);
        
        // Check if customer exists
        const existingCustomer = await prisma.customer.findUnique({
          where: {
            shopifyCustomerId_tenantId: {
              shopifyCustomerId: customerData.shopifyCustomerId,
              tenantId
            }
          }
        });

        if (existingCustomer) {
          // Update existing customer
          await prisma.customer.update({
            where: { id: existingCustomer.id },
            data: {
              ...customerData,
              updatedAt: new Date()
            }
          });
          results.updated++;
        } else {
          // Create new customer
          await prisma.customer.create({
            data: customerData
          });
          results.created++;
        }
      } catch (error) {
        console.error(`Error processing customer ${shopifyCustomer.id}:`, error);
        results.errors.push({
          customerId: shopifyCustomer.id,
          error: error.message
        });
      }
    }

    res.json({
      message: 'Customer ingestion completed',
      results
    });

  } catch (error) {
    console.error('Customer ingestion error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

// Ingest products from Shopify
router.post('/products', [
  query('full_sync')
    .optional()
    .isBoolean()
    .withMessage('full_sync must be a boolean')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const fullSync = req.query.full_sync === 'true';
    
    // Initialize Shopify service
    const shopify = new ShopifyService(
      req.tenant.shopifyStoreUrl, 
      req.tenant.shopifyAccessToken
    );

    let products;
    if (fullSync) {
      // Fetch all products
      products = await shopify.fetchAllPages(shopify.getProducts.bind(shopify), 250);
    } else {
      // Fetch recent products (last batch)
      products = await shopify.getProducts(250);
    }

    console.log(`Fetched ${products.length} products from Shopify for tenant ${tenantId}`);

    // Transform and upsert products
    const results = {
      created: 0,
      updated: 0,
      errors: []
    };

    for (const shopifyProduct of products) {
      try {
        const productData = transformProductData(shopifyProduct, tenantId);
        
        // Check if product exists
        const existingProduct = await prisma.product.findUnique({
          where: {
            shopifyProductId_tenantId: {
              shopifyProductId: productData.shopifyProductId,
              tenantId
            }
          }
        });

        if (existingProduct) {
          // Update existing product
          await prisma.product.update({
            where: { id: existingProduct.id },
            data: {
              ...productData,
              updatedAt: new Date()
            }
          });
          results.updated++;
        } else {
          // Create new product
          await prisma.product.create({
            data: productData
          });
          results.created++;
        }
      } catch (error) {
        console.error(`Error processing product ${shopifyProduct.id}:`, error);
        results.errors.push({
          productId: shopifyProduct.id,
          error: error.message
        });
      }
    }

    res.json({
      message: 'Product ingestion completed',
      results
    });

  } catch (error) {
    console.error('Product ingestion error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

// Ingest orders from Shopify
router.post('/orders', [
  query('full_sync')
    .optional()
    .isBoolean()
    .withMessage('full_sync must be a boolean'),
  query('status')
    .optional()
    .isIn(['open', 'closed', 'cancelled', 'any'])
    .withMessage('status must be one of: open, closed, cancelled, any')
], async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const tenantId = req.user.tenantId;
    const fullSync = req.query.full_sync === 'true';
    const status = req.query.status || 'any';
    
    // Initialize Shopify service
    const shopify = new ShopifyService(
      req.tenant.shopifyStoreUrl, 
      req.tenant.shopifyAccessToken
    );

    let orders;
    if (fullSync) {
      // Fetch all orders
      orders = await shopify.fetchAllPages(shopify.getOrders.bind(shopify), 250, null, status);
    } else {
      // Fetch recent orders (last batch)
      orders = await shopify.getOrders(250, null, status);
    }

    console.log(`Fetched ${orders.length} orders from Shopify for tenant ${tenantId}`);

    // Transform and upsert orders
    const results = {
      created: 0,
      updated: 0,
      orderItemsCreated: 0,
      errors: []
    };

    for (const shopifyOrder of orders) {
      try {
        const orderData = transformOrderData(shopifyOrder, tenantId);
        
        // Find or create customer if order has customer data
        let customerId = null;
        if (shopifyOrder.customer) {
          const customerData = transformCustomerData(shopifyOrder.customer, tenantId);
          
          const customer = await prisma.customer.upsert({
            where: {
              shopifyCustomerId_tenantId: {
                shopifyCustomerId: customerData.shopifyCustomerId,
                tenantId
              }
            },
            update: customerData,
            create: customerData
          });
          customerId = customer.id;
        }

        orderData.customerId = customerId;
        
        // Check if order exists
        const existingOrder = await prisma.order.findUnique({
          where: {
            shopifyOrderId_tenantId: {
              shopifyOrderId: orderData.shopifyOrderId,
              tenantId
            }
          },
          include: { orderItems: true }
        });

        let order;
        if (existingOrder) {
          // Update existing order
          order = await prisma.order.update({
            where: { id: existingOrder.id },
            data: {
              ...orderData,
              updatedAt: new Date()
            }
          });
          
          // Delete existing order items (we'll recreate them)
          await prisma.orderItem.deleteMany({
            where: { orderId: order.id }
          });
          
          results.updated++;
        } else {
          // Create new order
          order = await prisma.order.create({
            data: orderData
          });
          results.created++;
        }

        // Create order items
        for (const lineItem of shopifyOrder.line_items || []) {
          try {
            // Find or create product
            let productId = null;
            if (lineItem.product_id) {
              const product = await prisma.product.findUnique({
                where: {
                  shopifyProductId_tenantId: {
                    shopifyProductId: lineItem.product_id.toString(),
                    tenantId
                  }
                }
              });
              
              if (product) {
                productId = product.id;
              } else {
                // Product not found, you might want to fetch it from Shopify
                console.warn(`Product ${lineItem.product_id} not found for order ${shopifyOrder.id}`);
              }
            }

            if (productId) {
              await prisma.orderItem.create({
                data: {
                  orderId: order.id,
                  productId,
                  variantId: lineItem.variant_id?.toString(),
                  quantity: lineItem.quantity,
                  price: parseFloat(lineItem.price),
                  totalPrice: parseFloat(lineItem.price) * lineItem.quantity,
                  title: lineItem.title,
                  variantTitle: lineItem.variant_title
                }
              });
              results.orderItemsCreated++;
            }
          } catch (itemError) {
            console.error(`Error creating order item for order ${shopifyOrder.id}:`, itemError);
          }
        }

      } catch (error) {
        console.error(`Error processing order ${shopifyOrder.id}:`, error);
        results.errors.push({
          orderId: shopifyOrder.id,
          error: error.message
        });
      }
    }

    res.json({
      message: 'Order ingestion completed',
      results
    });

  } catch (error) {
    console.error('Order ingestion error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

// Full sync - ingest all data types
router.post('/full-sync', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    console.log(`Starting full sync for tenant ${tenantId}`);

    const results = {
      customers: null,
      products: null,
      orders: null,
      startTime: new Date().toISOString(),
      endTime: null,
      totalDuration: null
    };

    // Initialize Shopify service
    const shopify = new ShopifyService(
      req.tenant.shopifyStoreUrl, 
      req.tenant.shopifyAccessToken
    );

    try {
      // 1. Sync customers
      console.log('Syncing customers...');
      const customers = await shopify.fetchAllPages(shopify.getCustomers.bind(shopify), 250);
      let customerResults = { created: 0, updated: 0, errors: [] };
      
      for (const shopifyCustomer of customers) {
        try {
          const customerData = transformCustomerData(shopifyCustomer, tenantId);
          await prisma.customer.upsert({
            where: {
              shopifyCustomerId_tenantId: {
                shopifyCustomerId: customerData.shopifyCustomerId,
                tenantId
              }
            },
            update: customerData,
            create: customerData
          });
          customerResults.created++;
        } catch (error) {
          customerResults.errors.push({ customerId: shopifyCustomer.id, error: error.message });
        }
      }
      results.customers = customerResults;

      // 2. Sync products
      console.log('Syncing products...');
      const products = await shopify.fetchAllPages(shopify.getProducts.bind(shopify), 250);
      let productResults = { created: 0, updated: 0, errors: [] };
      
      for (const shopifyProduct of products) {
        try {
          const productData = transformProductData(shopifyProduct, tenantId);
          await prisma.product.upsert({
            where: {
              shopifyProductId_tenantId: {
                shopifyProductId: productData.shopifyProductId,
                tenantId
              }
            },
            update: productData,
            create: productData
          });
          productResults.created++;
        } catch (error) {
          productResults.errors.push({ productId: shopifyProduct.id, error: error.message });
        }
      }
      results.products = productResults;

      // 3. Sync orders
      console.log('Syncing orders...');
      const orders = await shopify.fetchAllPages(shopify.getOrders.bind(shopify), 250);
      let orderResults = { created: 0, updated: 0, orderItemsCreated: 0, errors: [] };
      
      for (const shopifyOrder of orders) {
        try {
          const orderData = transformOrderData(shopifyOrder, tenantId);
          
          // Handle customer relationship
          let customerId = null;
          if (shopifyOrder.customer) {
            const customer = await prisma.customer.findUnique({
              where: {
                shopifyCustomerId_tenantId: {
                  shopifyCustomerId: shopifyOrder.customer.id.toString(),
                  tenantId
                }
              }
            });
            customerId = customer?.id || null;
          }
          
          orderData.customerId = customerId;
          
          const order = await prisma.order.upsert({
            where: {
              shopifyOrderId_tenantId: {
                shopifyOrderId: orderData.shopifyOrderId,
                tenantId
              }
            },
            update: orderData,
            create: orderData
          });
          
          orderResults.created++;
          
          // Handle order items
          await prisma.orderItem.deleteMany({ where: { orderId: order.id } });
          
          for (const lineItem of shopifyOrder.line_items || []) {
            if (lineItem.product_id) {
              const product = await prisma.product.findUnique({
                where: {
                  shopifyProductId_tenantId: {
                    shopifyProductId: lineItem.product_id.toString(),
                    tenantId
                  }
                }
              });
              
              if (product) {
                await prisma.orderItem.create({
                  data: {
                    orderId: order.id,
                    productId: product.id,
                    variantId: lineItem.variant_id?.toString(),
                    quantity: lineItem.quantity,
                    price: parseFloat(lineItem.price),
                    totalPrice: parseFloat(lineItem.price) * lineItem.quantity,
                    title: lineItem.title,
                    variantTitle: lineItem.variant_title
                  }
                });
                orderResults.orderItemsCreated++;
              }
            }
          }
          
        } catch (error) {
          orderResults.errors.push({ orderId: shopifyOrder.id, error: error.message });
        }
      }
      results.orders = orderResults;

    } catch (error) {
      console.error('Full sync error:', error);
      return res.status(500).json({
        error: 'Sync failed',
        message: error.message,
        results
      });
    }

    results.endTime = new Date().toISOString();
    results.totalDuration = Date.parse(results.endTime) - Date.parse(results.startTime);

    console.log(`Full sync completed for tenant ${tenantId} in ${results.totalDuration}ms`);

    res.json({
      message: 'Full sync completed successfully',
      results
    });

  } catch (error) {
    console.error('Full sync error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: error.message
    });
  }
});

// Get ingestion status
router.get('/status', async (req, res) => {
  try {
    const tenantId = req.user.tenantId;
    
    const [customerCount, productCount, orderCount, orderItemCount] = await Promise.all([
      prisma.customer.count({ where: { tenantId } }),
      prisma.product.count({ where: { tenantId } }),
      prisma.order.count({ where: { tenantId } }),
      prisma.orderItem.count({
        where: {
          order: { tenantId }
        }
      })
    ]);

    // Get latest records to show last sync times
    const [latestCustomer, latestProduct, latestOrder] = await Promise.all([
      prisma.customer.findFirst({
        where: { tenantId },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true }
      }),
      prisma.product.findFirst({
        where: { tenantId },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true }
      }),
      prisma.order.findFirst({
        where: { tenantId },
        orderBy: { updatedAt: 'desc' },
        select: { updatedAt: true }
      })
    ]);

    res.json({
      status: {
        customers: {
          count: customerCount,
          lastSync: latestCustomer?.updatedAt || null
        },
        products: {
          count: productCount,
          lastSync: latestProduct?.updatedAt || null
        },
        orders: {
          count: orderCount,
          lastSync: latestOrder?.updatedAt || null
        },
        orderItems: {
          count: orderItemCount
        }
      }
    });

  } catch (error) {
    console.error('Get ingestion status error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to fetch ingestion status'
    });
  }
});

module.exports = router;