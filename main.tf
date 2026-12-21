variable "environment" {
  type    = string
  default = "plan"
}

output "environment" {
  value = var.environment
}
