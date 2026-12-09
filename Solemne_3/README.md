# Contratos entre frontend y backend

| Contrato | Archivo | Quién lo usa |
|---|---|---|
| REST público (rutas, verbos, roles, servicio destino) | [`rutas_api_gateway.md`](rutas_api_gateway.md), generado de `../api-gateway/routes.py` | FrontEnd → API Gateway → servicios |
| GraphQL (agregación orders + payments, panel de ventas) | `../graphql-gateway/src/schema.graphql` | FrontEnd (Mis pedidos, panel ADMIN) → API Gateway → GraphQL Gateway |
| gRPC con mTLS (reserva y descuento de stock) | `../../Backend/proto/inventory.proto` | orders → inventory |
| Colección de ejemplos ejecutables | `VinaUrbana.postman_collection.json` | Diagnóstico manual con Postman |
