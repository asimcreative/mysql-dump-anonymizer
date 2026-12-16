-- phpMyAdmin SQL Dump
-- version 5.2.1
-- https://www.phpmyadmin.net/
--
-- Host: 127.0.0.1

SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";
START TRANSACTION;
SET time_zone = "+00:00";

CREATE TABLE `customers` (
  `id` int(11) NOT NULL,
  `full_name` varchar(100) NOT NULL,
  `email` varchar(150) NOT NULL,
  `mobile` varchar(20) DEFAULT NULL,
  `city` varchar(50) DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

INSERT INTO `customers` (`id`, `email`, `full_name`, `mobile`, `city`) VALUES
(1, 'sara@company.pk', 'Sara Ahmed', '0333-1112223', 'Karachi'),
(2, 'bilal@company.pk', 'Bilal Raza', NULL, 'Lahore'),
(3, 'zain@company.pk', 'Zain ''Zee'' Malik', '+923451234567', 'Islamabad');

ALTER TABLE `customers`
  ADD PRIMARY KEY (`id`);
COMMIT;
