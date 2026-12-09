# Contrato REST publicado por el API Gateway

Generado desde `Conexion/api-gateway/routes.py` (la lista explícita de rutas: todo lo que no está aquí responde 404).
Base: `https://localhost:8443`. Sesión: cookie `vu_session` (HttpOnly, SameSite=Strict, Path=/api). Las operaciones que
modifican datos exigen la cabecera `X-Requested-With: XMLHttpRequest`. Errores: `{"error": {"code", "message", "requestId"}}`.

| ID | Verbo | Ruta externa | Acceso | Roles | Servicio destino | Ruta interna | Parámetros de consulta |
|---|---|---|---|---|---|---|---|
| S01 | GET | `/api/v1/products` | anonimo | — | inventory | `/products` | tipo, recomendado, pagina, tamano |
| S02 | POST | `/api/v1/orders/quote` | anonimo | — | orders | `/orders/quote` | — |
| S03 | POST | `/api/v1/auth/register` | anonimo | — | auth | `/register` | — |
| S04 | POST | `/api/v1/auth/login` | anonimo | — | auth | `/login` | — |
| S05 | POST | `/api/v1/auth/logout` | autenticado | ADMIN, CLIENTE, SOMMELIER | auth | `(especial)` | — |
| S06 | GET | `/api/v1/auth/session` | autenticado | ADMIN, CLIENTE, SOMMELIER | auth | `/session` | — |
| S07 | GET | `/api/v1/clients/me` | autenticado | CLIENTE | clients | `/clients/me` | — |
| S08 | PUT | `/api/v1/clients/me` | autenticado | CLIENTE | clients | `/clients/me` | — |
| S09 | DELETE | `/api/v1/clients/me` | autenticado | CLIENTE | clients | `/clients/me` | — |
| S10 | POST | `/api/v1/orders` | autenticado | CLIENTE | orders | `/orders` | — |
| S13 | POST | `/api/v1/orders/{id}/cancel` | autenticado | CLIENTE | orders | `/orders/{id}/cancel` | — |
| S14 | POST | `/api/v1/payments` | autenticado | CLIENTE | payments | `/payments` | — |
| S15 | POST | `/api/v1/payments/{id}/verify` | autenticado | CLIENTE | payments | `/payments/{id}/verify` | — |
| S16 | POST | `/api/v1/payments/webhook` | proveedor | — | payments | `/payments/webhook` | — |
| S17 | GET | `/api/v1/tastings/packages` | anonimo | — | tastings | `/tastings/packages` | — |
| S18 | GET | `/api/v1/tastings/availability` | anonimo | — | tastings | `/tastings/availability` | fecha |
| S19 | POST | `/api/v1/tastings/reservations` | autenticado | CLIENTE | tastings | `/tastings/reservations` | — |
| S20 | GET | `/api/v1/tastings/reservations/me` | autenticado | CLIENTE | tastings | `/tastings/reservations/me` | — |
| S21 | POST | `/api/v1/tastings/reservations/{id}/cancel` | autenticado | CLIENTE | tastings | `/tastings/reservations/{id}/cancel` | — |
| S22 | POST | `/api/v1/contact` | anonimo | — | clients | `/contact` | — |
| S23 | GET | `/api/v1/admin/products` | autenticado | ADMIN | inventory | `/admin/products` | — |
| S24 | POST | `/api/v1/admin/products` | autenticado | ADMIN | inventory | `/admin/products` | — |
| S25 | PUT | `/api/v1/admin/products/{id}` | autenticado | ADMIN | inventory | `/admin/products/{id}` | — |
| S26 | PATCH | `/api/v1/admin/products/{id}/stock` | autenticado | ADMIN | inventory | `/admin/products/{id}/stock` | — |
| S27 | DELETE | `/api/v1/admin/products/{id}` | autenticado | ADMIN | inventory | `/admin/products/{id}` | — |
| S28 | GET | `/api/v1/admin/orders` | autenticado | ADMIN | orders | `/admin/orders` | estado, pagina, tamano |
| S29 | PATCH | `/api/v1/admin/orders/{id}/status` | autenticado | ADMIN | orders | `/admin/orders/{id}/status` | — |
| S30 | GET | `/api/v1/admin/tastings/reservations` | autenticado | ADMIN, SOMMELIER | tastings | `/admin/tastings/reservations` | fecha |
| S31 | PATCH | `/api/v1/admin/tastings/reservations/{id}/status` | autenticado | ADMIN, SOMMELIER | tastings | `/admin/tastings/reservations/{id}/status` | — |
| S32 | GET | `/api/v1/admin/contact` | autenticado | ADMIN | clients | `/admin/contact` | estado, pagina, tamano |
| S33 | PATCH | `/api/v1/admin/contact/{id}` | autenticado | ADMIN | clients | `/admin/contact/{id}` | — |
| G01 | POST | `/api/v1/graphql` | autenticado | ADMIN, CLIENTE, SOMMELIER | graphql | `/graphql` | — |
