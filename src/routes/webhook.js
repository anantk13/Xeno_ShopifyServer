const express = require('express');
const crypto = require('crypto');
const { PrismaClient } = require('@prisma/client');
const ShopifyService = require('../services/shopify');

const router = express.Router();
const prisma = new PrismaClient();

// Middleware to verify Shopify webhook signature
const verifyShopifyWebhook = (req, res, next) => {
  try {
    const signature = req.get('X-Shopify-Hmac-Sha256');
    const body = req.body;
    const shopDomain = req.get('X-Shopify-Shop-Domain');
    
    if (!signature || !shopDomain) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Missing webhook signature or shop domain'
      });
    }

    // Find tenant by shop domain
    const shopUrl = `https://${shopDomain}`;
    
    // We'll verify the webhook using the webhook secret
    // In production, you might want to store webhook secrets per tenant
    const webhookSecret = process.env.WEBHOOK_SECRET;
    
    if (!webhookSecret) {
      console.error('WEBHOOK_SECRET not configured');
      return res.status(500).json({
        error: 'Server configuration error',
        message: 'Webhook verification not configured'
      });
    }

    // Verify signature
    const isValid = ShopifyService.verifyWebhook(body, signature, webhookSecret);
    
    if (!isValid) {
      console.warn(`Invalid webhook signature from ${shopDomain}`);
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid webhook signature'
      });
    }

    // Parse the JSON body
    try {
      req.webhookData = JSON.parse(body.toString());
      req.shopDomain = shopDomain;
      req.shopUrl = shopUrl;
    } catch (parseError) {
      console.error('Failed to parse webhook body:', parseError);
      return res.status(400).json({
        error: 'Bad request',
        message: 'Invalid JSON in webhook body'
      });
    }

    next();
  } catch (error) {
    console.error('Webhook verification error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Webhook verification failed'
    });
  }
};

// Helper function to find tenant by shop URL
const findTenant = async (shopUrl) => {
  return await prisma.tenant.findFirst({
    where: {
      shopifyStoreUrl: shopUrl,
      isActive: true
    }
  });
};

// Helper functions for data transformation (reuse from ingestion routes)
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

const transformProductData = (shopifyProduct, tenantId) => {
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

// Customer webhooks
router.post('/customers/create', verifyShopifyWebhook, async (req, res) => {
  try {
    const customer = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      console.warn(`Tenant not found for shop ${req.shopUrl}`);
      return res.status(404).json({
        error: 'Tenant not found',
        message: 'No active tenant found for this shop'
      });
    }

    const customerData = transformCustomerData(customer, tenant.id);
    
    // Create or update customer
    await prisma.customer.upsert({
      where: {
        shopifyCustomerId_tenantId: {
          shopifyCustomerId: customerData.shopifyCustomerId,
          tenantId: tenant.id
        }
      },
      update: customerData,
      create: customerData
    });

    console.log(`Customer ${customer.id} created/updated for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Customer processed successfully' });

  } catch (error) {
    console.error('Customer create webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process customer webhook'
    });
  }
});

router.post('/customers/update', verifyShopifyWebhook, async (req, res) => {
  try {
    const customer = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      return res.status(404).json({
        error: 'Tenant not found'
      });
    }

    const customerData = transformCustomerData(customer, tenant.id);
    
    await prisma.customer.upsert({
      where: {
        shopifyCustomerId_tenantId: {
          shopifyCustomerId: customerData.shopifyCustomerId,
          tenantId: tenant.id
        }
      },
      update: customerData,
      create: customerData
    });

    console.log(`Customer ${customer.id} updated for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Customer updated successfully' });

  } catch (error) {
    console.error('Customer update webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process customer update webhook'
    });
  }
});

// Product webhooks
router.post('/products/create', verifyShopifyWebhook, async (req, res) => {
  try {
    const product = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      return res.status(404).json({
        error: 'Tenant not found'
      });
    }

    const productData = transformProductData(product, tenant.id);
    
    await prisma.product.upsert({
      where: {
        shopifyProductId_tenantId: {
          shopifyProductId: productData.shopifyProductId,
          tenantId: tenant.id
        }
      },
      update: productData,
      create: productData
    });

    console.log(`Product ${product.id} created/updated for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Product processed successfully' });

  } catch (error) {
    console.error('Product create webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process product webhook'
    });
  }
});

router.post('/products/update', verifyShopifyWebhook, async (req, res) => {
  try {
    const product = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      return res.status(404).json({
        error: 'Tenant not found'
      });
    }

    const productData = transformProductData(product, tenant.id);
    
    await prisma.product.upsert({
      where: {
        shopifyProductId_tenantId: {
          shopifyProductId: productData.shopifyProductId,
          tenantId: tenant.id
        }
      },
      update: productData,
      create: productData
    });

    console.log(`Product ${product.id} updated for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Product updated successfully' });

  } catch (error) {
    console.error('Product update webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process product update webhook'
    });
  }
});

// Order webhooks
router.post('/orders/create', verifyShopifyWebhook, async (req, res) => {
  try {
    const order = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      return res.status(404).json({
        error: 'Tenant not found'
      });
    }

    const orderData = transformOrderData(order, tenant.id);
    
    // Handle customer relationship
    let customerId = null;
    if (order.customer) {
      const customerData = transformCustomerData(order.customer, tenant.id);
      
      const customer = await prisma.customer.upsert({
        where: {
          shopifyCustomerId_tenantId: {
            shopifyCustomerId: customerData.shopifyCustomerId,
            tenantId: tenant.id
          }
        },
        update: customerData,
        create: customerData
      });
      customerId = customer.id;
    }
    
    orderData.customerId = customerId;
    
    // Create or update order
    const savedOrder = await prisma.order.upsert({
      where: {
        shopifyOrderId_tenantId: {
          shopifyOrderId: orderData.shopifyOrderId,
          tenantId: tenant.id
        }
      },
      update: orderData,
      create: orderData
    });

    // Handle order items
    if (order.line_items && order.line_items.length > 0) {
      // Delete existing order items
      await prisma.orderItem.deleteMany({
        where: { orderId: savedOrder.id }
      });
      
      // Create new order items
      for (const lineItem of order.line_items) {
        try {
          if (lineItem.product_id) {
            const product = await prisma.product.findUnique({
              where: {
                shopifyProductId_tenantId: {
                  shopifyProductId: lineItem.product_id.toString(),
                  tenantId: tenant.id
                }
              }
            });
            
            if (product) {
              await prisma.orderItem.create({
                data: {
                  orderId: savedOrder.id,
                  productId: product.id,
                  variantId: lineItem.variant_id?.toString(),
                  quantity: lineItem.quantity,
                  price: parseFloat(lineItem.price),
                  totalPrice: parseFloat(lineItem.price) * lineItem.quantity,
                  title: lineItem.title,
                  variantTitle: lineItem.variant_title
                }
              });
            }
          }
        } catch (itemError) {
          console.error(`Error processing order item for order ${order.id}:`, itemError);
        }
      }
    }

    console.log(`Order ${order.id} created/updated for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Order processed successfully' });

  } catch (error) {
    console.error('Order create webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process order webhook'
    });
  }
});

router.post('/orders/update', verifyShopifyWebhook, async (req, res) => {
  try {
    const order = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      return res.status(404).json({
        error: 'Tenant not found'
      });
    }

    const orderData = transformOrderData(order, tenant.id);
    
    // Handle customer relationship
    let customerId = null;
    if (order.customer) {
      const customer = await prisma.customer.findUnique({
        where: {
          shopifyCustomerId_tenantId: {
            shopifyCustomerId: order.customer.id.toString(),
            tenantId: tenant.id
          }
        }
      });
      customerId = customer?.id || null;
    }
    
    orderData.customerId = customerId;
    
    // Update order
    await prisma.order.upsert({
      where: {
        shopifyOrderId_tenantId: {
          shopifyOrderId: orderData.shopifyOrderId,
          tenantId: tenant.id
        }
      },
      update: orderData,
      create: orderData
    });

    console.log(`Order ${order.id} updated for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Order updated successfully' });

  } catch (error) {
    console.error('Order update webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process order update webhook'
    });
  }
});

// Custom event webhook for cart abandonment
router.post('/events/cart-abandoned', verifyShopifyWebhook, async (req, res) => {
  try {
    const eventData = req.webhookData;
    const tenant = await findTenant(req.shopUrl);
    
    if (!tenant) {
      return res.status(404).json({
        error: 'Tenant not found'
      });
    }

    // Find customer if available
    let customerId = null;
    if (eventData.customer_id) {
      const customer = await prisma.customer.findUnique({
        where: {
          shopifyCustomerId_tenantId: {
            shopifyCustomerId: eventData.customer_id.toString(),
            tenantId: tenant.id
          }
        }
      });
      customerId = customer?.id || null;
    }

    // Create custom event
    await prisma.customEvent.create({
      data: {
        tenantId: tenant.id,
        eventType: 'cart_abandoned',
        customerId,
        sessionId: eventData.session_id || null,
        eventData: {
          cartValue: eventData.cart_value || 0,
          itemCount: eventData.item_count || 0,
          items: eventData.items || [],
          abandonedAt: eventData.abandoned_at || new Date().toISOString(),
          ...eventData // Include any other relevant data
        }
      }
    });

    console.log(`Cart abandonment event recorded for tenant ${tenant.id}`);
    res.status(200).json({ message: 'Cart abandonment event recorded successfully' });

  } catch (error) {
    console.error('Cart abandonment webhook error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to process cart abandonment event'
    });
  }
});

// Test webhook endpoint (for development)
router.post('/test', (req, res) => {
  console.log('Test webhook received:', {
    headers: req.headers,
    body: req.body.toString()
  });
  
  res.status(200).json({
    message: 'Test webhook received successfully',
    timestamp: new Date().toISOString()
  });
});

// Webhook management endpoints for tenants
router.get('/status', async (req, res) => {
  try {
    // This would typically require authentication, but for now return basic status
    res.json({
      webhooks: {
        'customers/create': 'active',
        'customers/update': 'active', 
        'products/create': 'active',
        'products/update': 'active',
        'orders/create': 'active',
        'orders/update': 'active',
        'events/cart-abandoned': 'active'
      },
      lastProcessed: new Date().toISOString()
    });
  } catch (error) {
    console.error('Webhook status error:', error);
    res.status(500).json({
      error: 'Internal server error',
      message: 'Failed to get webhook status'
    });
  }
});

module.exports = router;